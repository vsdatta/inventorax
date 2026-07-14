import { eq } from "drizzle-orm";
import {
  db,
  sourcesTable,
  extractionJobsTable,
  inventionCandidatesTable,
  evidenceItemsTable,
} from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { cleanupRawIfEphemeral } from "./sourceRetention";
import { logger } from "./logger";

const objectStorageService = new ObjectStorageService();

const MAX_TEXT_CHARS = 200_000; // guardrail so a single huge file can't blow up memory/AI calls
const CHUNK_SIZE = 4_000;

export async function downloadSourceBuffer(objectPath: string): Promise<Buffer> {
  const file = await objectStorageService.getObjectEntityFile(objectPath);
  const [buffer] = await file.download();
  return buffer;
}

/** Extracts plain text from a buffer based on the declared source type. Static
 * analysis / parsing only — never executes uploaded content. */
export async function extractText(
  buffer: Buffer,
  sourceType: string,
): Promise<string> {
  switch (sourceType) {
    case "markdown":
    case "txt":
    case "csv":
    case "json":
    case "yaml":
    case "code":
      return buffer.toString("utf-8").slice(0, MAX_TEXT_CHARS);
    case "pdf": {
      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: buffer });
      try {
        const result = await parser.getText();
        return result.text.slice(0, MAX_TEXT_CHARS);
      } finally {
        await parser.destroy();
      }
    }
    case "docx": {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer });
      return result.value.slice(0, MAX_TEXT_CHARS);
    }
    case "zip":
      // ZIPs are handled by the project forensic-audit pipeline, not plain
      // text extraction.
      return "";
    default:
      return buffer.toString("utf-8").slice(0, MAX_TEXT_CHARS);
  }
}

export function chunkText(text: string): { index: number; text: string }[] {
  const chunks: { index: number; text: string }[] = [];
  for (let i = 0, idx = 0; i < text.length; i += CHUNK_SIZE, idx++) {
    chunks.push({ index: idx, text: text.slice(i, i + CHUNK_SIZE) });
  }
  return chunks;
}

/**
 * Resumable extraction worker. Marks the job running, extracts text,
 * chunks it, and asks the grounded candidate extractor to propose invention
 * candidates with evidence citations back to the exact chunk. Any failure
 * is captured on the job row (visible in the Import Center) rather than
 * thrown — the job can be retried via POST /sources/:id/extraction-jobs.
 */
export async function runExtractionJob(jobId: string): Promise<void> {
  const [job] = await db
    .select()
    .from(extractionJobsTable)
    .where(eq(extractionJobsTable.id, jobId));
  if (!job) return;

  await db
    .update(extractionJobsTable)
    .set({ status: "running", startedAt: new Date(), attempts: job.attempts + 1 })
    .where(eq(extractionJobsTable.id, jobId));

  try {
    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, job.sourceId));
    if (!source) throw new Error("Source not found");

    await db
      .update(sourcesTable)
      .set({ status: "processing" })
      .where(eq(sourcesTable.id, source.id));

    if (source.sourceType === "zip") {
      // ZIP sources are ingested via the forensic-audit pipeline
      // (POST /projects). Mark extraction as a no-op success so the source
      // vault doesn't show a stuck "processing" file.
      await db
        .update(extractionJobsTable)
        .set({
          status: "succeeded",
          finishedAt: new Date(),
          resultSummary: { note: "ZIP routed to project forensic audit" },
        })
        .where(eq(extractionJobsTable.id, jobId));
      await db
        .update(sourcesTable)
        .set({ status: "processed" })
        .where(eq(sourcesTable.id, source.id));
      return;
    }

    const buffer = await downloadSourceBuffer(source.objectPath);
    const text = await extractText(buffer, source.sourceType);
    const chunks = chunkText(text);

    const candidates = await proposeCandidatesFromText({
      sourceId: source.id,
      filename: source.filename,
      chunks,
    });

    for (const candidate of candidates) {
      const [row] = await db
        .insert(inventionCandidatesTable)
        .values({
          id: newId("cand"),
          sourceId: source.id,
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
          locator: { chunkIndex: ev.chunkIndex },
          excerpt: ev.excerpt,
          sourceSha256: source.sha256,
        });
      }
    }

    await db
      .update(extractionJobsTable)
      .set({
        status: "succeeded",
        finishedAt: new Date(),
        resultSummary: {
          chunkCount: chunks.length,
          candidateCount: candidates.length,
        },
      })
      .where(eq(extractionJobsTable.id, jobId));

    await db
      .update(sourcesTable)
      .set({ status: "processed", lastAnalyzedAt: new Date() })
      .where(eq(sourcesTable.id, source.id));

    await cleanupRawIfEphemeral(source, "extraction completed successfully");

    await recordAuditEvent({
      action: "extraction.succeeded",
      entityType: "source",
      entityId: source.id,
      metadata: { candidateCount: candidates.length },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error({ err: error, jobId }, "extraction job failed");
    await db
      .update(extractionJobsTable)
      .set({ status: "failed", finishedAt: new Date(), error: message })
      .where(eq(extractionJobsTable.id, jobId));
    await db
      .update(sourcesTable)
      .set({ status: "failed", ingestNotes: message })
      .where(eq(sourcesTable.id, job.sourceId));
    await recordAuditEvent({
      action: "extraction.failed",
      entityType: "source",
      entityId: job.sourceId,
      metadata: { error: message },
    });
  }
}

interface ProposedCandidate {
  title: string;
  description: string;
  rationale: string;
  evidence: { chunkIndex: number; excerpt: string }[];
}

/**
 * Grounded candidate extraction: asks the model to propose invention
 * candidates strictly from the provided chunks, requiring a verbatim
 * excerpt + chunk index for every claim. If the model can't ground a claim
 * in the text, it must omit it rather than invent one ("insufficient
 * evidence" fallback happens implicitly by returning fewer candidates).
 */
async function proposeCandidatesFromText(params: {
  sourceId: string;
  filename: string;
  chunks: { index: number; text: string }[];
}): Promise<ProposedCandidate[]> {
  if (params.chunks.length === 0) return [];
  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY) return [];

  try {
    const { openai } = await import(
      "@workspace/integrations-openai-ai-server"
    );

    // Cap how much we send in one call; long documents still get scanned in
    // batches, but each batch bounded so responses stay grounded and fast.
    const batches: { index: number; text: string }[][] = [];
    for (let i = 0; i < params.chunks.length; i += 6) {
      batches.push(params.chunks.slice(i, i + 6));
    }

    const results: ProposedCandidate[] = [];
    for (const batch of batches.slice(0, 5)) {
      const numbered = batch
        .map((c) => `--- CHUNK ${c.index} ---\n${c.text}`)
        .join("\n\n");

      const response = await openai.chat.completions.create({
        model: "gpt-5.4",
        max_completion_tokens: 4096,
        messages: [
          {
            role: "system",
            content:
              "You are a patent-intake analyst. Identify candidate inventions " +
              "(novel technical concepts, methods, systems, or designs) " +
              "described in the provided document chunks. Only propose a " +
              "candidate if you can quote a verbatim excerpt from the text as " +
              "evidence, with its chunk index. If nothing qualifies, return an " +
              "empty array. Respond with strict JSON: " +
              '{"candidates":[{"title":string,"description":string,' +
              '"rationale":string,"evidence":[{"chunkIndex":number,' +
              '"excerpt":string}]}]}',
          },
          {
            role: "user",
            content: `Source file: ${params.filename}\n\n${numbered}`,
          },
        ],
        response_format: { type: "json_object" },
      });

      const content = response.choices[0]?.message?.content;
      if (!content) continue;
      try {
        const parsed = JSON.parse(content) as {
          candidates?: ProposedCandidate[];
        };
        for (const c of parsed.candidates ?? []) {
          if (c.title && c.description && c.evidence?.length) {
            results.push(c);
          }
        }
      } catch {
        // Model returned non-JSON; skip this batch rather than guessing.
      }
    }
    return results;
  } catch (error) {
    logger.warn({ err: error }, "candidate extraction skipped");
    return [];
  }
}
