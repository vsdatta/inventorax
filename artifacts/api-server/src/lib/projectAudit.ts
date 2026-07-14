import { createHash } from "node:crypto";
import path from "node:path";
import AdmZip from "adm-zip";
import { eq } from "drizzle-orm";
import {
  db,
  projectsTable,
  sourcesTable,
  inventionCandidatesTable,
  inventionsTable,
  evidenceItemsTable,
} from "@workspace/db";
import { downloadSourceBuffer } from "./extraction";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { logger } from "./logger";

// --- ZIP security hardening limits ---
const MAX_TOTAL_UNCOMPRESSED_BYTES = 500 * 1024 * 1024; // 500MB decompression-bomb guard
const MAX_FILE_COUNT = 20_000;
const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 100; // flag suspiciously high ratios as potential bombs
const EXECUTABLE_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".sh",
  ".bat",
  ".cmd",
  ".msi",
  ".app",
]);
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".json",
  ".md",
  ".txt",
  ".py",
  ".go",
  ".rb",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".css",
  ".html",
  ".yaml",
  ".yml",
  ".sql",
  ".toml",
  ".env.example",
]);

interface FileInventoryEntry {
  path: string;
  sizeBytes: number;
  sha256: string;
  isExecutable: boolean;
  suspiciousRatio: boolean;
}

/**
 * Static-analysis-only forensic audit of an uploaded ZIP. Never executes any
 * file inside the archive. Hardened against path traversal, decompression
 * bombs, and oversized/overcounted archives per Phase 1 security
 * requirements.
 */
export async function runProjectAudit(projectId: string): Promise<void> {
  const [project] = await db
    .select()
    .from(projectsTable)
    .where(eq(projectsTable.id, projectId));
  if (!project) return;

  await db
    .update(projectsTable)
    .set({ status: "running" })
    .where(eq(projectsTable.id, projectId));

  try {
    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, project.sourceId));
    if (!source) throw new Error("Source not found");

    const zipBuffer = await downloadSourceBuffer(source.objectPath);
    const zip = new AdmZip(zipBuffer);
    const entries = zip.getEntries();

    if (entries.length > MAX_FILE_COUNT) {
      throw new Error(
        `Archive contains ${entries.length} files, exceeding the ${MAX_FILE_COUNT} file safety limit`,
      );
    }

    const inventory: FileInventoryEntry[] = [];
    const securityFindings: Array<{
      severity: string;
      file: string;
      description: string;
    }> = [];
    let totalUncompressed = 0;
    const textSamples: { file: string; text: string }[] = [];
    const dbApiSignals: string[] = [];

    for (const entry of entries) {
      if (entry.isDirectory) continue;

      // Path traversal guard: reject entries that escape the archive root.
      const normalized = path.posix.normalize(entry.entryName);
      if (normalized.startsWith("..") || path.posix.isAbsolute(normalized)) {
        securityFindings.push({
          severity: "critical",
          file: entry.entryName,
          description: "Path traversal attempt detected in archive entry; skipped",
        });
        continue;
      }

      const size = entry.header.size;
      totalUncompressed += size;
      if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error(
          "Archive exceeds total uncompressed size safety limit (possible decompression bomb)",
        );
      }
      if (size > MAX_SINGLE_FILE_BYTES) {
        securityFindings.push({
          severity: "warning",
          file: normalized,
          description: `File exceeds ${MAX_SINGLE_FILE_BYTES} byte single-file limit; contents skipped`,
        });
        continue;
      }

      const compressedSize = Math.max(entry.header.compressedSize, 1);
      const ratio = size / compressedSize;
      const suspiciousRatio = ratio > MAX_COMPRESSION_RATIO;
      if (suspiciousRatio) {
        securityFindings.push({
          severity: "warning",
          file: normalized,
          description: `Unusually high compression ratio (${ratio.toFixed(0)}x); possible decompression bomb`,
        });
      }

      const ext = path.posix.extname(normalized).toLowerCase();
      const isExecutable = EXECUTABLE_EXTENSIONS.has(ext);
      if (isExecutable) {
        securityFindings.push({
          severity: "info",
          file: normalized,
          description: "Executable/binary file detected; not analyzed or executed",
        });
      }

      const data = entry.getData();
      const sha256 = createHash("sha256").update(data).digest("hex");

      inventory.push({
        path: normalized,
        sizeBytes: size,
        sha256,
        isExecutable,
        suspiciousRatio,
      });

      if (!isExecutable && TEXT_EXTENSIONS.has(ext) && textSamples.length < 40) {
        const text = data.toString("utf-8").slice(0, 4_000);
        textSamples.push({ file: normalized, text });
        if (/schema|CREATE TABLE|pgTable|prisma|mongoose/i.test(text)) {
          dbApiSignals.push(`${normalized}: possible schema/model definition`);
        }
        if (/router\.(get|post|put|patch|delete)|app\.(get|post|put|patch|delete)|@(Get|Post|Put|Delete)Mapping/i.test(text)) {
          dbApiSignals.push(`${normalized}: possible API endpoint definitions`);
        }
      }
    }

    // Dedup by hash to flag files that already exist as evidence elsewhere.
    const dedupNotes = findDuplicateHashes(inventory);

    const architectureSummary = await summarizeArchitecture({
      projectName: project.name,
      inventory,
      textSamples,
    });

    const missingEvidence: string[] = [];
    if (textSamples.length === 0) {
      missingEvidence.push(
        "No readable text/code files were found to analyze for candidate inventions.",
      );
    }

    const candidates = await extractCandidatesFromCode({
      projectName: project.name,
      textSamples,
    });

    const existingInventions = await db.select().from(inventionsTable);
    const duplicateMatches = findNearestInventionMatches(
      candidates.map((c) => c.title),
      existingInventions,
    );

    for (const candidate of candidates) {
      const [row] = await db
        .insert(inventionCandidatesTable)
        .values({
          id: newId("cand"),
          projectId: project.id,
          title: candidate.title,
          description: candidate.description,
          rationale: candidate.rationale,
        })
        .returning();

      for (const ev of candidate.evidence) {
        await db.insert(evidenceItemsTable).values({
          id: newId("ev"),
          candidateId: row.id,
          sourceId: source.id,
          locator: { file: ev.file },
          excerpt: ev.excerpt,
          sourceSha256: source.sha256,
        });
      }
    }

    await db
      .update(projectsTable)
      .set({
        status: "completed",
        fileCount: inventory.length,
        totalSizeBytes: totalUncompressed,
        architectureSummary,
        dbApiMap: { signals: dbApiSignals },
        securityFindings,
        duplicateMatches,
        missingEvidence: [...missingEvidence, ...dedupNotes],
      })
      .where(eq(projectsTable.id, projectId));

    await recordAuditEvent({
      action: "project.audit_completed",
      entityType: "project",
      entityId: projectId,
      metadata: { fileCount: inventory.length, candidateCount: candidates.length },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ err: error, projectId }, "project audit failed");
    await db
      .update(projectsTable)
      .set({ status: "failed", error: message })
      .where(eq(projectsTable.id, projectId));
    await recordAuditEvent({
      action: "project.audit_failed",
      entityType: "project",
      entityId: projectId,
      metadata: { error: message },
    });
  }
}

function findDuplicateHashes(inventory: FileInventoryEntry[]): string[] {
  const seen = new Map<string, string>();
  const notes: string[] = [];
  for (const entry of inventory) {
    const existingPath = seen.get(entry.sha256);
    if (existingPath) {
      notes.push(`Duplicate content: ${entry.path} matches ${existingPath}`);
    } else {
      seen.set(entry.sha256, entry.path);
    }
  }
  return notes;
}

function findNearestInventionMatches(
  candidateTitles: string[],
  existing: { id: string; title: string }[],
): Array<{ candidateTitle: string; inventionId: string; similarity: number; reason: string }> {
  const matches: Array<{
    candidateTitle: string;
    inventionId: string;
    similarity: number;
    reason: string;
  }> = [];
  for (const title of candidateTitles) {
    for (const inv of existing) {
      const similarity = jaccardWordSimilarity(title, inv.title);
      if (similarity > 0.4) {
        matches.push({
          candidateTitle: title,
          inventionId: inv.id,
          similarity,
          reason: "Title token overlap",
        });
      }
    }
  }
  return matches;
}

function jaccardWordSimilarity(a: string, b: string): number {
  const wordsA = new Set(a.toLowerCase().split(/\W+/).filter(Boolean));
  const wordsB = new Set(b.toLowerCase().split(/\W+/).filter(Boolean));
  const intersection = [...wordsA].filter((w) => wordsB.has(w)).length;
  const union = new Set([...wordsA, ...wordsB]).size;
  return union === 0 ? 0 : intersection / union;
}

async function summarizeArchitecture(params: {
  projectName: string;
  inventory: FileInventoryEntry[];
  textSamples: { file: string; text: string }[];
}): Promise<Record<string, unknown>> {
  const extCounts: Record<string, number> = {};
  for (const f of params.inventory) {
    const ext = path.posix.extname(f.path).toLowerCase() || "(none)";
    extCounts[ext] = (extCounts[ext] ?? 0) + 1;
  }

  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY || params.textSamples.length === 0) {
    return { fileTypeCounts: extCounts, notes: "AI summary unavailable — file-type histogram only" };
  }

  try {
    const { openai } = await import("@workspace/integrations-openai-ai-server");
    const sample = params.textSamples
      .slice(0, 20)
      .map((s) => `--- ${s.file} ---\n${s.text}`)
      .join("\n\n");
    const response = await openai.chat.completions.create({
      model: "gpt-5.4",
      max_completion_tokens: 2048,
      messages: [
        {
          role: "system",
          content:
            "You are a senior software architect performing a static, read-only " +
            "review of an uploaded codebase. Summarize the tech stack, layers, and " +
            "notable patterns in 1-2 short paragraphs. Do not speculate beyond the " +
            "provided file excerpts.",
        },
        { role: "user", content: `Project: ${params.projectName}\n\n${sample}` },
      ],
    });
    const summary = response.choices[0]?.message?.content ?? "";
    return { fileTypeCounts: extCounts, summary };
  } catch (error) {
    logger.warn({ err: error }, "architecture summary skipped");
    return { fileTypeCounts: extCounts, notes: "AI summary unavailable" };
  }
}

interface ProposedCandidate {
  title: string;
  description: string;
  rationale: string;
  evidence: { file: string; excerpt: string }[];
}

async function extractCandidatesFromCode(params: {
  projectName: string;
  textSamples: { file: string; text: string }[];
}): Promise<ProposedCandidate[]> {
  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY || params.textSamples.length === 0) {
    return [];
  }
  try {
    const { openai } = await import("@workspace/integrations-openai-ai-server");
    const sample = params.textSamples
      .slice(0, 20)
      .map((s) => `--- ${s.file} ---\n${s.text}`)
      .join("\n\n");

    const response = await openai.chat.completions.create({
      model: "gpt-5.4",
      max_completion_tokens: 4096,
      messages: [
        {
          role: "system",
          content:
            "You are a patent-intake analyst reviewing source code (read-only, " +
            "never execute it). Identify candidate inventions: novel algorithms, " +
            "architectures, or technical methods evident in the code. Every " +
            "candidate must cite a verbatim excerpt and the file it came from. " +
            "If nothing qualifies, return an empty array. Respond with strict " +
            'JSON: {"candidates":[{"title":string,"description":string,' +
            '"rationale":string,"evidence":[{"file":string,"excerpt":string}]}]}',
        },
        { role: "user", content: `Project: ${params.projectName}\n\n${sample}` },
      ],
      response_format: { type: "json_object" },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) return [];
    const parsed = JSON.parse(content) as { candidates?: ProposedCandidate[] };
    return (parsed.candidates ?? []).filter(
      (c) => c.title && c.description && c.evidence?.length,
    );
  } catch (error) {
    logger.warn({ err: error }, "code candidate extraction skipped");
    return [];
  }
}
