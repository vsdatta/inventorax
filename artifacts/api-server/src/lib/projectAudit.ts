import { createHash } from "node:crypto";
import path from "node:path";
import { eq, and, ne } from "drizzle-orm";
import {
  db,
  projectsTable,
  sourcesTable,
  projectBatchesTable,
  inventionCandidatesTable,
  inventionsTable,
  evidenceItemsTable,
  codeSymbolsTable,
  architectureComponentsTable,
  auditEventsTable,
  type Project,
  type Source,
  type BatchItemResult,
} from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import {
  readZipCentralDirectory,
  extractZipEntryData,
  CorruptZipError,
  UnsupportedZipFeatureError,
  type ZipCentralDirectoryEntry,
} from "./zipCentralDirectory";
import {
  ingestionConfig,
  classifyEntryPath,
  matchDefaultExcludeCategory,
  DEFAULT_EXCLUDE_CATEGORIES,
  EXECUTABLE_EXTENSIONS,
  TEXT_EXTENSIONS,
} from "./ingestionConfig";
import { cleanupRawIfEphemeral } from "./sourceRetention";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { logger } from "./logger";
import { sweepStaleReadinessScores } from "./commercialization";
import { backfillProjectImpactGraph } from "./impactGraph";
import { emitJobCompletionNotification } from "./jobNotifications";
import {
  invalidateFromChangeSet,
  recomputeInvalidatedReadinessScores,
  recomputeInvalidatedPublicationCandidates,
} from "./invalidationEngine";
import {
  getOrCreateJobRunForProject,
  markJobRunRunning,
  markJobRunTerminal,
  syncPhaseAndCheckControl,
  checkPauseOrCancelMidPhase,
  JobPausedSignal,
  JobCancelledSignal,
} from "./jobRunControl";
import { jobRunsTable, type JobRun } from "@workspace/db";
import { withCheckpoint, recordCheckpointResult, recordCheckpointFailure, findCheckpoint, isCheckpointReusable } from "./jobCheckpoints";

const storageService = new ObjectStorageService();

// Rejection reasons here are always specific and real (capacity/security),
// never a bare file-count check. File count alone never rejects an archive.
const PHASES = [
  "ARCHIVE_INVENTORY",
  "FILE_CLASSIFICATION",
  "HIGH_PRIORITY_EXTRACTION",
  "MECHANISM_EXTRACTION",
  "INVENTION_COMPARISON",
  "REPORT_GENERATION",
  "CLEANUP",
  "COMPLETE",
] as const;
type Phase = (typeof PHASES)[number];

// Mirrors the project's fine-grained pipeline phase onto the source's own
// lifecycle status, so the Source Vault shows what's actually happening
// (inventory scan / code analysis / architecture analysis) instead of a
// generic "processing" spinner for the whole audit duration.
const PHASE_TO_SOURCE_STATUS: Record<Phase, string> = {
  ARCHIVE_INVENTORY: "inventory_scan",
  FILE_CLASSIFICATION: "inventory_scan",
  HIGH_PRIORITY_EXTRACTION: "code_analysis",
  MECHANISM_EXTRACTION: "architecture_analysis",
  INVENTION_COMPARISON: "architecture_analysis",
  REPORT_GENERATION: "architecture_analysis",
  CLEANUP: "architecture_analysis",
  COMPLETE: "processed",
};

/**
 * Advances the source's own lifecycle status to mirror the audit phase.
 * Never overrides a manually "archived" source — archiving is a deliberate
 * founder action and should stick even if a stale re-audit is still in
 * flight.
 */
async function setSourcePhaseStatus(sourceId: string, phase: Phase): Promise<void> {
  await db
    .update(sourcesTable)
    .set({ status: PHASE_TO_SOURCE_STATUS[phase] })
    .where(and(eq(sourcesTable.id, sourceId), ne(sourcesTable.status, "archived")));
}

interface FileInventoryEntry {
  path: string;
  sizeBytes: number;
  sha256?: string;
  isExecutable: boolean;
  suspiciousRatio: boolean;
  classification: "skip" | "high" | "normal" | "low";
  contentSkipped: boolean;
  // CRC-32 straight from the ZIP central directory (see zipCentralDirectory.ts).
  // Populated for every entry so a later Analyze-Changes-Only run can tell
  // whether a file's content actually changed without re-reading it.
  crc32?: number;
  // Set during an Analyze-Changes-Only run: true when this entry matched
  // the previous version's entry at the same path (same crc32), meaning its
  // content, hash, and text sample were reused rather than reprocessed.
  unchanged?: boolean;
}

interface TextSample {
  file: string;
  text: string;
}

interface RetainedIntelligence {
  inventory: FileInventoryEntry[];
  securityFindings: Array<{ severity: string; file: string; description: string }>;
  textSamples: TextSample[];
  dbApiSignals: string[];
  totalUncompressedBytes: number;
}

interface FileChangeSet {
  filesAdded: string[];
  filesModified: string[];
  filesRemoved: string[];
  filesRenamed: Array<{ from: string; to: string }>;
}

/**
 * Pure file-level diff between the current inventory and the previous
 * version's inventory. Renames are detected heuristically: a path that
 * disappeared and a path that appeared with identical crc32+size are paired
 * as one rename rather than reported as an independent remove and add. Used
 * both to record the founder-facing change-set audit event and to drive
 * incremental (changed-files-only) re-analysis downstream.
 */
function computeFileChangeSet(
  inventory: FileInventoryEntry[],
  previousEntryByPath: Map<string, FileInventoryEntry>,
): FileChangeSet {
  const currentEntryByPath = new Map(inventory.map((entry) => [entry.path, entry]));

  const filesAdded: string[] = [];
  const filesModified: string[] = [];
  for (const entry of inventory) {
    const previousEntry = previousEntryByPath.get(entry.path);
    if (!previousEntry) filesAdded.push(entry.path);
    else if (!entry.unchanged) filesModified.push(entry.path);
  }

  const filesRemoved: string[] = [];
  for (const previousPath of previousEntryByPath.keys()) {
    if (!currentEntryByPath.has(previousPath)) filesRemoved.push(previousPath);
  }

  // Pair added/removed entries that share identical content (crc32+size) —
  // that's a rename/move, not an independent add and remove.
  const removedPathByContentKey = new Map<string, string>();
  for (const removedPath of filesRemoved) {
    const entry = previousEntryByPath.get(removedPath);
    if (entry?.crc32 === undefined) continue;
    removedPathByContentKey.set(`${entry.crc32}:${entry.sizeBytes}`, removedPath);
  }
  const filesRenamed: Array<{ from: string; to: string }> = [];
  const netAdded: string[] = [];
  for (const addedPath of filesAdded) {
    const entry = currentEntryByPath.get(addedPath);
    const key = entry?.crc32 !== undefined ? `${entry.crc32}:${entry.sizeBytes}` : undefined;
    const fromPath = key ? removedPathByContentKey.get(key) : undefined;
    if (fromPath) {
      filesRenamed.push({ from: fromPath, to: addedPath });
      removedPathByContentKey.delete(key!);
    } else {
      netAdded.push(addedPath);
    }
  }
  const renamedFromPaths = new Set(filesRenamed.map((r) => r.from));
  const netRemoved = filesRemoved.filter((p) => !renamedFromPaths.has(p));

  return { filesAdded: netAdded, filesModified, filesRemoved: netRemoved, filesRenamed };
}

/**
 * Records an immutable "source_change_detected" audit event (entityType
 * "project", entityId = this project's id) — the change set a founder can
 * inspect via "View Change Set" without re-reading the archive. Also
 * carries the incremental-reanalysis stats (files reparsed vs. reused) so
 * the work-reduction claim is auditable, not asserted. Idempotent per
 * project id: a resumed run that re-executes Phase 1 after a crash will not
 * create a duplicate event.
 */
async function recordSourceChangeEvent(params: {
  project: Project;
  source: Source;
  changeSet: FileChangeSet;
  codeIntelStats?: { filesReparsed: number; filesReused: number; aiCallsAvoided: boolean };
}): Promise<void> {
  const { project, source, changeSet, codeIntelStats } = params;

  const [existing] = await db
    .select({ id: auditEventsTable.id })
    .from(auditEventsTable)
    .where(
      and(
        eq(auditEventsTable.entityType, "project"),
        eq(auditEventsTable.entityId, project.id),
        eq(auditEventsTable.action, "source_change_detected"),
      ),
    )
    .limit(1);
  if (existing) return;

  const previousProject = project.previousVersionId
    ? (
        await db
          .select({ sourceHashAtAnalysis: projectsTable.sourceHashAtAnalysis })
          .from(projectsTable)
          .where(eq(projectsTable.id, project.previousVersionId))
      )[0]
    : undefined;

  const originMetadata = source.originMetadata as { commitSha?: string } | null;

  await recordAuditEvent({
    action: "source_change_detected",
    entityType: "project",
    entityId: project.id,
    metadata: {
      sourceId: source.id,
      previousProjectId: project.previousVersionId,
      previousSourceHash: previousProject?.sourceHashAtAnalysis ?? null,
      currentSourceHash: source.sha256,
      revisionId: originMetadata?.commitSha ?? null,
      filesAdded: changeSet.filesAdded,
      filesModified: changeSet.filesModified,
      filesRemoved: changeSet.filesRemoved,
      filesRenamed: changeSet.filesRenamed,
      counts: {
        added: changeSet.filesAdded.length,
        modified: changeSet.filesModified.length,
        removed: changeSet.filesRemoved.length,
        renamed: changeSet.filesRenamed.length,
      },
      codeIntelStats,
    },
  });
}

/**
 * True incremental re-analysis for code symbols + architecture components:
 * only the changed/added files' text is ever sent to the AI extractor.
 * Unchanged files' symbols are carried forward verbatim from the previous
 * version (new row ids, identical content — no re-parse, no AI call).
 * Renamed files carry their previous symbols forward under the new path
 * (lineage preserved, no duplicate). Removed files' symbols are retired by
 * simply not being carried forward. Architecture components are rebuilt
 * from the merged symbol set only when something was actually reparsed;
 * when a run has zero changed files, the previous version's components are
 * carried forward the same way, skipping that AI call entirely too.
 */
async function extractCodeIntelligenceIncremental(params: {
  projectName: string;
  previousProjectId: string;
  textSamples: TextSample[];
  changeSet: FileChangeSet;
  unchangedPaths: Set<string>;
}): Promise<{
  symbols: ProposedCodeSymbol[];
  components: ProposedArchitectureComponent[];
  stats: { filesReparsed: number; filesReused: number; aiCallsAvoided: boolean };
}> {
  const { projectName, previousProjectId, textSamples, changeSet, unchangedPaths } = params;

  const renameByTo = new Map(changeSet.filesRenamed.map((r) => [r.to, r.from]));
  const carryForwardPaths = new Set<string>([...unchangedPaths, ...renameByTo.values()]);
  const pathRemap = new Map<string, string>(changeSet.filesRenamed.map((r) => [r.from, r.to]));
  const excludeFromAi = new Set<string>([...unchangedPaths, ...renameByTo.keys()]);

  const previousSymbolRows = await db
    .select()
    .from(codeSymbolsTable)
    .where(eq(codeSymbolsTable.projectId, previousProjectId));

  const carriedForwardSymbols: ProposedCodeSymbol[] = previousSymbolRows
    .filter((row) => carryForwardPaths.has(row.filePath))
    .map((row) => ({
      file: pathRemap.get(row.filePath) ?? row.filePath,
      symbolType: row.symbolType,
      name: row.name,
      description: row.description,
      excerpt: row.excerpt,
    }));

  const changedTextSamples = textSamples.filter((s) => !excludeFromAi.has(s.file));
  const newSymbols =
    changedTextSamples.length > 0
      ? await extractCodeSymbols({ projectName, textSamples: changedTextSamples })
      : [];

  const symbols = [...carriedForwardSymbols, ...newSymbols];

  let components: ProposedArchitectureComponent[];
  if (newSymbols.length === 0) {
    // Nothing new to group — carry the previous architecture components
    // forward verbatim (resolved by symbol name, which every carried-forward
    // symbol keeps, so no id remap is needed) instead of paying for another
    // grouping call over an unchanged symbol set.
    const oldIdToName = new Map(previousSymbolRows.map((row) => [row.id, row.name]));
    const previousComponents = await db
      .select()
      .from(architectureComponentsTable)
      .where(eq(architectureComponentsTable.projectId, previousProjectId));
    components = previousComponents.map((c) => ({
      layer: c.layer,
      name: c.name,
      description: c.description,
      evidenceSymbolNames: (c.evidenceSymbolIds ?? [])
        .map((id) => oldIdToName.get(id))
        .filter((name): name is string => Boolean(name)),
    }));
  } else {
    components = await mapArchitectureComponents({ projectName, symbols });
  }

  return {
    symbols,
    components,
    stats: {
      filesReparsed: changedTextSamples.length,
      filesReused: carriedForwardSymbols.length > 0 ? textSamples.length - changedTextSamples.length : 0,
      aiCallsAvoided: newSymbols.length === 0,
    },
  };
}

/**
 * Static-analysis-only forensic audit of an uploaded ZIP. Never executes any
 * file inside the archive.
 *
 * Streaming + batched + resumable: the ZIP central directory is read via
 * targeted byte-range requests (never a full-archive buffer load), entries
 * are classified and processed in checkpointed batches, and progress is
 * persisted after every batch so a crash mid-run resumes from the last
 * completed batch instead of restarting from scratch. File *count* alone
 * never causes rejection — only real capacity/security limits do.
 */
export async function runProjectAudit(projectId: string): Promise<void> {
  const [project] = await db
    .select()
    .from(projectsTable)
    .where(eq(projectsTable.id, projectId));
  if (!project) return;

  const resuming =
    (project.status === "running" || project.status === "paused") && !!project.currentPhase;

  if (!resuming) {
    await db
      .update(projectsTable)
      .set({ status: "running", currentPhase: "ARCHIVE_INVENTORY" })
      .where(eq(projectsTable.id, projectId));
  } else if (project.status === "paused") {
    // Resume: flip the project back to "running" (currentPhase already
    // correctly names the phase to resume into — never reset it here).
    await db.update(projectsTable).set({ status: "running" }).where(eq(projectsTable.id, projectId));
  }

  const jobRun = await getOrCreateJobRunForProject({
    projectId,
    sourceId: project.sourceId,
    analysisMode: project.analysisMode as "full_rebuild" | "changes_only" | "re_evaluate",
  });
  await markJobRunRunning(jobRun.id);

  try {
    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, project.sourceId));
    if (!source) throw new Error("Source not found");

    if (project.analysisMode === "re_evaluate") {
      await runReEvaluate(project, source, jobRun);
      return;
    }

    await setSourcePhaseStatus(source.id, "ARCHIVE_INVENTORY");

    if (source.rawDeletedAt) {
      throw new AuditRejectionError(
        `The raw archive for this source was deleted (ephemeral retention) on ${source.rawDeletedAt.toISOString()}. Re-upload the archive and start a new audit to analyze it again; a Re-Evaluate run can still reuse the retained intelligence from a prior version.`,
      );
    }

    const file = await storageService.getObjectEntityFile(source.objectPath);

    // Analyze-Changes-Only: load the previous version's per-file inventory
    // (path -> crc32/sha256) and text samples so unchanged files can be
    // recognized from cheap ZIP metadata alone and skipped entirely in
    // Phase 3, instead of re-reading and re-hashing every file the way a
    // full Re-Audit does.
    let previousRetained: RetainedIntelligence | undefined;
    const previousEntryByPath = new Map<string, FileInventoryEntry>();
    const previousTextByPath = new Map<string, string>();
    if (project.analysisMode === "changes_only" && project.previousVersionId) {
      const [previousProject] = await db
        .select()
        .from(projectsTable)
        .where(eq(projectsTable.id, project.previousVersionId));
      previousRetained = previousProject?.retainedIntelligence as RetainedIntelligence | undefined;
      for (const entry of previousRetained?.inventory ?? []) {
        previousEntryByPath.set(entry.path, entry);
      }
      for (const sample of previousRetained?.textSamples ?? []) {
        previousTextByPath.set(sample.file, sample.text);
      }
    }

    // --- Phase 1: streaming central-directory inventory ---
    const { entries } = await readZipCentralDirectory(file);

    const inventory: FileInventoryEntry[] = [];
    const securityFindings: RetainedIntelligence["securityFindings"] = [];
    let totalUncompressed = 0;
    let unchangedCount = 0;
    const excludedCountById = new Map<string, number>();

    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const normalized = path.posix.normalize(entry.name);
      if (normalized.startsWith("..") || path.posix.isAbsolute(normalized)) {
        securityFindings.push({
          severity: "critical",
          file: entry.name,
          description: "Path traversal attempt detected in archive entry; skipped",
        });
        continue;
      }

      totalUncompressed += entry.uncompressedSize;
      if (totalUncompressed > ingestionConfig.maxExpandedBytes) {
        throw new AuditRejectionError(
          `Archive exceeds the ${ingestionConfig.maxExpandedBytes} byte total-expanded-size safety limit (possible decompression bomb)`,
        );
      }

      // Default exclude-list: node_modules, vendor, build output, coverage,
      // caches, .git, lockfiles. Dropped before inventory/analysis entirely
      // (never counted toward fileCount) unless this run explicitly opted
      // out via includeExcludedPaths. Bomb-protection accounting above still
      // applies to excluded entries so the exclude-list can't be used to
      // bypass the expanded-size safety limit.
      if (!project.includeExcludedPaths) {
        const excludeCategory = matchDefaultExcludeCategory(normalized);
        if (excludeCategory) {
          excludedCountById.set(excludeCategory.id, (excludedCountById.get(excludeCategory.id) ?? 0) + 1);
          continue;
        }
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

      const compressedSize = Math.max(entry.compressedSize, 1);
      const ratio = entry.uncompressedSize / compressedSize;
      const suspiciousRatio = ratio > ingestionConfig.maxCompressionRatio;
      if (suspiciousRatio) {
        securityFindings.push({
          severity: "warning",
          file: normalized,
          description: `Unusually high compression ratio (${ratio.toFixed(0)}x); possible decompression bomb`,
        });
      }

      const contentSkipped = entry.uncompressedSize > ingestionConfig.maxSingleFileBytes;
      if (contentSkipped) {
        securityFindings.push({
          severity: "warning",
          file: normalized,
          description: `File exceeds ${ingestionConfig.maxSingleFileBytes} byte single-file limit; contents skipped`,
        });
      }

      const previousEntry = previousEntryByPath.get(normalized);
      const unchanged = Boolean(
        previousEntry &&
          previousEntry.sizeBytes === entry.uncompressedSize &&
          previousEntry.crc32 === entry.crc32,
      );
      if (unchanged) unchangedCount++;

      inventory.push({
        path: normalized,
        sizeBytes: entry.uncompressedSize,
        isExecutable,
        suspiciousRatio,
        classification: contentSkipped ? "skip" : classifyEntryPath(normalized),
        contentSkipped,
        crc32: entry.crc32,
        unchanged,
        sha256: unchanged ? previousEntry?.sha256 : undefined,
      });
    }

    const excludedFileSummary = DEFAULT_EXCLUDE_CATEGORIES.map((c) => ({
      id: c.id,
      label: c.label,
      count: excludedCountById.get(c.id) ?? 0,
    })).filter((c) => c.count > 0);

    const changeSet: FileChangeSet | undefined =
      project.analysisMode === "changes_only" && project.previousVersionId && previousRetained
        ? computeFileChangeSet(inventory, previousEntryByPath)
        : undefined;

    await db
      .update(projectsTable)
      .set({
        currentPhase: "FILE_CLASSIFICATION",
        fileCount: inventory.length,
        totalSizeBytes: totalUncompressed,
        securityFindings,
        excludedFileSummary,
        sourceHashAtAnalysis: source.sha256,
        retentionMode: source.retentionMode,
      })
      .where(eq(projectsTable.id, projectId));
    await syncPhaseAndCheckControl({
      jobRunId: jobRun.id,
      lastCompletedPhase: "ARCHIVE_INVENTORY",
      currentPhase: "FILE_CLASSIFICATION",
      filesProcessed: inventory.length,
    });

    // --- Phase 2: classification / ordering (high priority first) ---
    const priorityOrder: Record<FileInventoryEntry["classification"], number> = {
      high: 0,
      normal: 1,
      low: 2,
      skip: 3,
    };
    const ordered = [...inventory]
      .map((entry, idx) => ({ entry, idx }))
      .sort((a, b) => {
        const diff = priorityOrder[a.entry.classification] - priorityOrder[b.entry.classification];
        return diff !== 0 ? diff : a.idx - b.idx;
      })
      .map((x) => x.entry);
    const entryByPath = new Map(entries.map((e) => [path.posix.normalize(e.name), e]));

    const batchSize = ingestionConfig.batchSize;
    const totalBatches = Math.ceil(ordered.length / batchSize) || 0;
    await db
      .update(projectsTable)
      .set({ currentPhase: "HIGH_PRIORITY_EXTRACTION", totalBatches })
      .where(eq(projectsTable.id, projectId));
    await setSourcePhaseStatus(source.id, "HIGH_PRIORITY_EXTRACTION");
    await syncPhaseAndCheckControl({
      jobRunId: jobRun.id,
      lastCompletedPhase: "FILE_CLASSIFICATION",
      currentPhase: "HIGH_PRIORITY_EXTRACTION",
    });

    // --- Phase 3: batched, checkpointed extraction ---
    const textSamples: TextSample[] = [];
    const dbApiSignals: string[] = [];
    let failureCount = 0;
    let warningCount = securityFindings.filter((f) => f.severity !== "info").length;

    const existingBatches = await db
      .select()
      .from(projectBatchesTable)
      .where(
        and(
          eq(projectBatchesTable.projectId, projectId),
          eq(projectBatchesTable.phase, "HIGH_PRIORITY_EXTRACTION"),
        ),
      );
    const succeededBatchByIndex = new Map(
      existingBatches.filter((b) => b.status === "succeeded").map((b) => [b.batchIndex, b]),
    );

    for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
      const itemStart = batchIndex * batchSize;
      const itemEnd = Math.min(itemStart + batchSize, ordered.length);
      const batch = ordered.slice(itemStart, itemEnd);
      const priorBatch = succeededBatchByIndex.get(batchIndex);
      // Only trust a prior "succeeded" batch as fully replayable if it has a
      // stored result for every non-skip item we expect to see in this
      // batch. Older checkpoint rows written before per-item `results` was
      // persisted (or a row that only covered a subset) must NOT be
      // silently treated as done — that would drop hashes/text evidence for
      // any item missing a stored result while still reporting success.
      const expectedResultPaths = batch.filter((item) => item.classification !== "skip" && !item.unchanged);
      const priorResultByPath = new Map((priorBatch?.results ?? []).map((r) => [r.path, r]));
      const priorBatchFullyCovered =
        !!priorBatch && expectedResultPaths.every((item) => priorResultByPath.has(item.path));

      if (priorBatch && priorBatchFullyCovered) {
        // Resumed run: this batch already completed before a crash/restart,
        // and we have a complete record of what it did. Replay its stored
        // per-item results instead of re-fetching and re-hashing content —
        // the whole point of checkpointing batches is that a resume never
        // re-pays the I/O cost of already-finished work.
        for (const item of batch) {
          const prior = priorResultByPath.get(item.path);
          if (!prior) continue;
          item.sha256 = prior.sha256 ?? item.sha256;
          if (prior.textSample !== undefined && textSamples.length < ingestionConfig.maxTextSamples) {
            textSamples.push({ file: item.path, text: prior.textSample });
            for (const signal of prior.dbApiSignals ?? []) dbApiSignals.push(signal);
          }
        }
        await db
          .update(projectsTable)
          .set({ completedBatches: batchIndex + 1, securityFindings })
          .where(eq(projectsTable.id, projectId));
        continue;
      }

      // Reprocessing for real: either this batch has never been attempted,
      // or a prior "succeeded" row exists but doesn't fully cover the items
      // we expect (a legacy/partial checkpoint) — reuse that row's id rather
      // than inserting a second row for the same batchIndex.
      const batchRowId = priorBatch?.id ?? newId("pbatch");
      if (priorBatch) {
        await db
          .update(projectBatchesTable)
          .set({ status: "running", results: null, startedAt: new Date(), finishedAt: null })
          .where(eq(projectBatchesTable.id, batchRowId));
      } else {
        await db.insert(projectBatchesTable).values({
          id: batchRowId,
          projectId,
          phase: "HIGH_PRIORITY_EXTRACTION",
          batchIndex,
          status: "running",
          itemStart,
          itemEnd,
          startedAt: new Date(),
        });
      }

      let processedCount = 0;
      const batchResults: BatchItemResult[] = [];
      for (const item of batch) {
        try {
          if (item.classification === "skip") {
            processedCount++;
            continue; // metadata-only entries never trigger a content fetch
          }
          if (item.unchanged) {
            // Analyze-Changes-Only: this file's crc32 matched the previous
            // version at the same path, so its content is reused verbatim —
            // no fetch, no re-hash. Carry forward its prior text sample (if
            // any) and any db/API signals derived from it, respecting the
            // same sample budget as freshly processed files.
            const reusedText = previousTextByPath.get(item.path);
            const reusedSignals = (previousRetained?.dbApiSignals ?? []).filter((signal) =>
              signal.startsWith(`${item.path}:`),
            );
            if (reusedText !== undefined && textSamples.length < ingestionConfig.maxTextSamples) {
              textSamples.push({ file: item.path, text: reusedText });
              dbApiSignals.push(...reusedSignals);
            }
            batchResults.push({
              path: item.path,
              sha256: item.sha256,
              textSample: reusedText,
              dbApiSignals: reusedSignals,
            });
            processedCount++;
            continue;
          }
          const zipEntry = entryByPath.get(item.path);
          if (!zipEntry) continue;

          const data = await extractZipEntryData(file, zipEntry);
          item.sha256 = createHash("sha256").update(data).digest("hex");
          const itemResult: BatchItemResult = { path: item.path, sha256: item.sha256 };

          const ext = path.posix.extname(item.path).toLowerCase();
          if (
            !item.isExecutable &&
            TEXT_EXTENSIONS.has(ext) &&
            textSamples.length < ingestionConfig.maxTextSamples &&
            processedCount < ingestionConfig.parseableFilesPerBatch
          ) {
            const text = data.toString("utf-8").slice(0, 4_000);
            textSamples.push({ file: item.path, text });
            itemResult.textSample = text;
            const signals: string[] = [];
            if (/schema|CREATE TABLE|pgTable|prisma|mongoose/i.test(text)) {
              signals.push(`${item.path}: possible schema/model definition`);
            }
            if (
              /router\.(get|post|put|patch|delete)|app\.(get|post|put|patch|delete)|@(Get|Post|Put|Delete)Mapping/i.test(
                text,
              )
            ) {
              signals.push(`${item.path}: possible API endpoint definitions`);
            }
            dbApiSignals.push(...signals);
            itemResult.dbApiSignals = signals;
          }
          batchResults.push(itemResult);
          processedCount++;
        } catch (error) {
          // Partial-failure isolation: one bad entry (corrupt data,
          // unsupported per-entry compression, encryption) is recorded as a
          // warning/failure and processing continues with the rest of the
          // batch and archive.
          failureCount++;
          const message = error instanceof Error ? error.message : String(error);
          securityFindings.push({
            severity: "warning",
            file: item.path,
            description: `Entry could not be processed and was skipped: ${message}`,
          });
        }
      }

      await db
        .update(projectBatchesTable)
        .set({ status: "succeeded", processedCount, results: batchResults, finishedAt: new Date() })
        .where(eq(projectBatchesTable.id, batchRowId));

      await db
        .update(projectsTable)
        .set({ completedBatches: batchIndex + 1, securityFindings })
        .where(eq(projectsTable.id, projectId));

      // Batch boundaries are real, safe checkpoints (each batch's results are
      // already durably persisted in project_batches above) — pause/cancel
      // can be honored here without waiting for the whole phase to finish,
      // and a later resume re-derives `existingBatches` from scratch, so it
      // transparently skips every batch already marked "succeeded" here.
      await syncPhaseAndCheckControl({
        jobRunId: jobRun.id,
        lastCompletedPhase: "FILE_CLASSIFICATION",
        currentPhase: "HIGH_PRIORITY_EXTRACTION",
        filesSkipped: failureCount,
        warningCount: securityFindings.filter((f) => f.severity !== "info").length,
      });
    }

    // Dedup by hash to flag files that already exist as evidence elsewhere.
    const dedupNotes = findDuplicateHashes(inventory);

    await db
      .update(projectsTable)
      .set({ currentPhase: "MECHANISM_EXTRACTION" })
      .where(eq(projectsTable.id, projectId));
    await setSourcePhaseStatus(source.id, "MECHANISM_EXTRACTION");
    await syncPhaseAndCheckControl({
      jobRunId: jobRun.id,
      lastCompletedPhase: "HIGH_PRIORITY_EXTRACTION",
      currentPhase: "MECHANISM_EXTRACTION",
      filesSkipped: failureCount,
    });

    const mechanismCkptBase = {
      jobRunId: jobRun.id,
      projectId,
      phase: "MECHANISM_EXTRACTION",
      analysisVersion: projectId,
    } as const;

    await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
    const { result: architectureSummary } = await withCheckpoint(
      { ...mechanismCkptBase, unitType: "architecture_summary", unitKey: "main" },
      { inventory: inventory.map((e) => e.path), textSampleCount: textSamples.length },
      async () => ({ result: await summarizeArchitecture({ projectName: project.name, inventory, textSamples }) }),
    );

    let codeSymbols: ProposedCodeSymbol[];
    let architectureComponents: ProposedArchitectureComponent[];
    let codeIntelStats: { filesReparsed: number; filesReused: number; aiCallsAvoided: boolean } | undefined;
    if (changeSet && project.previousVersionId) {
      await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
      const unchangedPaths = new Set(inventory.filter((e) => e.unchanged).map((e) => e.path));
      const { result: incremental } = await withCheckpoint(
        { ...mechanismCkptBase, unitType: "incremental_code_intelligence", unitKey: "main" },
        { previousProjectId: project.previousVersionId, changeSet, textSampleCount: textSamples.length },
        async () => ({
          result: await extractCodeIntelligenceIncremental({
            projectName: project.name,
            previousProjectId: project.previousVersionId as string,
            textSamples,
            changeSet,
            unchangedPaths,
          }),
        }),
      );
      codeSymbols = incremental.symbols;
      architectureComponents = incremental.components;
      codeIntelStats = incremental.stats;
    } else {
      await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
      const { result: symbolResult } = await withCheckpoint(
        { ...mechanismCkptBase, unitType: "symbol_extraction", unitKey: "main" },
        { textSampleCount: textSamples.length },
        async () => ({ result: await extractCodeSymbols({ projectName: project.name, textSamples }) }),
      );
      codeSymbols = symbolResult;

      await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
      const { result: componentResult } = await withCheckpoint(
        { ...mechanismCkptBase, unitType: "component_mapping", unitKey: "main" },
        { symbolCount: codeSymbols.length },
        async () => ({ result: await mapArchitectureComponents({ projectName: project.name, symbols: codeSymbols }) }),
      );
      architectureComponents = componentResult;
    }
    await persistCodeIntelligence({
      projectId,
      sourceId: source.id,
      symbols: codeSymbols,
      components: architectureComponents,
    });

    if (changeSet) {
      await recordSourceChangeEvent({ project, source, changeSet, codeIntelStats });
    }

    const missingEvidence: string[] = [];
    if (textSamples.length === 0) {
      missingEvidence.push(
        "No readable text/code files were found to analyze for candidate inventions.",
      );
    }

    await db
      .update(projectsTable)
      .set({ currentPhase: "INVENTION_COMPARISON" })
      .where(eq(projectsTable.id, projectId));
    await setSourcePhaseStatus(source.id, "INVENTION_COMPARISON");
    await syncPhaseAndCheckControl({
      jobRunId: jobRun.id,
      lastCompletedPhase: "MECHANISM_EXTRACTION",
      currentPhase: "INVENTION_COMPARISON",
    });

    const comparisonCkptBase = {
      jobRunId: jobRun.id,
      projectId,
      phase: "INVENTION_COMPARISON",
      analysisVersion: projectId,
    } as const;

    await checkPauseOrCancelMidPhase(jobRun.id, "INVENTION_COMPARISON");
    const { result: candidates } = await withCheckpoint(
      { ...comparisonCkptBase, unitType: "candidate_extraction", unitKey: "main" },
      { textSampleCount: textSamples.length },
      async () => ({ result: await extractCandidatesFromCode({ projectName: project.name, textSamples }) }),
    );

    const existingInventions = await db.select().from(inventionsTable);
    const duplicateMatches = findNearestInventionMatches(
      candidates.map((c) => c.title),
      existingInventions,
    );

    // Per-candidate persistence is its own checkpoint unit — the natural
    // atomic boundary in this loop. A single candidate's insert failure
    // is caught and recorded as a FAILED checkpoint rather than aborting
    // every candidate after it; a retry re-attempts only the failed ones
    // (and never re-inserts an already-SUCCEEDED candidate, which is what
    // previously produced duplicate invention_candidates rows on retry).
    let evidenceCount = 0;
    let candidatesPersisted = 0;
    let candidatesFailed = 0;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      await checkPauseOrCancelMidPhase(jobRun.id, "INVENTION_COMPARISON");
      const unitIdentity = {
        ...comparisonCkptBase,
        unitType: "candidate_persist",
        unitKey: `${i}:${candidate.title}`,
      };
      const candidateInput = { title: candidate.title, description: candidate.description, evidenceCount: candidate.evidence.length };
      const existingUnit = await findCheckpoint(unitIdentity);
      if (isCheckpointReusable(existingUnit, candidateInput)) {
        const cached = existingUnit.payload as { evidenceCount: number } | null;
        evidenceCount += cached?.evidenceCount ?? 0;
        candidatesPersisted++;
        continue;
      }
      try {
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

        let candidateEvidenceCount = 0;
        for (const ev of candidate.evidence) {
          await db.insert(evidenceItemsTable).values({
            id: newId("ev"),
            candidateId: row.id,
            sourceId: source.id,
            locator: { file: ev.file },
            excerpt: ev.excerpt,
            sourceSha256: source.sha256,
          });
          candidateEvidenceCount++;
        }
        evidenceCount += candidateEvidenceCount;
        candidatesPersisted++;
        await recordCheckpointResult(unitIdentity, candidateInput, { candidateId: row.id, evidenceCount: candidateEvidenceCount }, row.id);
      } catch (error) {
        candidatesFailed++;
        const message = error instanceof Error ? error.message : String(error);
        await recordCheckpointFailure(unitIdentity, candidateInput, message);
        logger.error({ err: message, projectId, candidateTitle: candidate.title }, "candidate persistence failed (isolated, continuing)");
      }
    }

    await db
      .update(projectsTable)
      .set({ currentPhase: "REPORT_GENERATION" })
      .where(eq(projectsTable.id, projectId));
    await setSourcePhaseStatus(source.id, "REPORT_GENERATION");
    await syncPhaseAndCheckControl({
      jobRunId: jobRun.id,
      lastCompletedPhase: "INVENTION_COMPARISON",
      currentPhase: "REPORT_GENERATION",
      evidenceCreated: evidenceCount,
      candidatesCreated: candidatesPersisted,
    });

    if (candidatesFailed > 0) {
      missingEvidence.push(
        `${candidatesFailed} candidate invention${candidatesFailed === 1 ? "" : "s"} failed to persist and can be retried individually without redoing the rest.`,
      );
    }

    const retainedIntelligence: RetainedIntelligence = {
      inventory,
      securityFindings,
      textSamples,
      dbApiSignals,
      totalUncompressedBytes: totalUncompressed,
    };

    await db
      .update(projectsTable)
      .set({
        currentPhase: "CLEANUP",
        architectureSummary,
        dbApiMap: { signals: dbApiSignals },
        securityFindings,
        duplicateMatches,
        missingEvidence: [...missingEvidence, ...dedupNotes],
        retainedIntelligence,
        warningCount,
        failureCount,
        evidenceCount,
        candidateCount: candidatesPersisted,
      })
      .where(eq(projectsTable.id, projectId));
    await setSourcePhaseStatus(source.id, "CLEANUP");
    await syncPhaseAndCheckControl({
      jobRunId: jobRun.id,
      lastCompletedPhase: "REPORT_GENERATION",
      currentPhase: "CLEANUP",
      warningCount,
      filesSkipped: failureCount,
      evidenceCreated: evidenceCount,
      candidatesCreated: candidatesPersisted,
    });

    await cleanupRawIfEphemeral(source, "project audit completed successfully");
    await db
      .update(sourcesTable)
      .set({ lastAnalyzedAt: new Date() })
      .where(eq(sourcesTable.id, source.id));

    const finalStatus = failureCount > 0 ? "completed_with_warnings" : "completed";
    const [completedProject] = await db
      .update(projectsTable)
      .set({ status: finalStatus, currentPhase: "COMPLETE" })
      .where(eq(projectsTable.id, projectId))
      .returning();
    await setSourcePhaseStatus(source.id, "COMPLETE");

    const completionEvent = await recordAuditEvent({
      action: "project.audit_completed",
      entityType: "project",
      entityId: projectId,
      metadata: {
        fileCount: inventory.length,
        candidateCount: candidatesPersisted,
        failureCount,
        warningCount,
        totalBatches,
        ...(project.analysisMode === "changes_only"
          ? { unchangedFileCount: unchangedCount, changedFileCount: inventory.length - unchangedCount }
          : {}),
      },
    });

    await runPostAuditCascade(projectId, jobRun.id);

    await markJobRunTerminal({
      jobRunId: jobRun.id,
      status: finalStatus === "completed_with_warnings" ? "COMPLETED_WITH_WARNINGS" : "COMPLETED",
      auditEventId: completionEvent.id,
      warningCount,
      filesSkipped: failureCount,
      filesProcessed: inventory.length,
      evidenceCreated: evidenceCount,
      candidatesCreated: candidatesPersisted,
    });

    // Notification is emitted last, after the post-audit cascade, so its
    // founder-review-required count reflects any revisions the cascade
    // itself opened (see invalidationEngine.ts) — never before.
    const [finalProject] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
    await emitJobCompletionNotification({
      project: finalProject ?? completedProject,
      auditEvent: completionEvent,
      outcome: finalStatus === "completed_with_warnings" ? "completed_with_warnings" : "completed",
      jobRunId: jobRun.id,
      initiatedBy: jobRun.initiatedBy,
    }).catch((err) =>
      logger.error({ err, projectId }, "emitJobCompletionNotification failed (non-fatal)"),
    );
  } catch (error) {
    if (error instanceof JobPausedSignal || error instanceof JobCancelledSignal) {
      // Not a failure — the pipeline unwound cleanly at a phase boundary
      // because a pause/cancel was requested. `transitionToPaused` (called
      // from syncPhaseAndCheckControl) already persisted the terminal
      // job_run + projects status; only the notification is left to send.
      const outcome = error instanceof JobPausedSignal ? "paused" : "cancelled";
      const [signalledProject] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
      const [signalledJobRun] = await db.select().from(jobRunsTable).where(eq(jobRunsTable.id, error.jobRunId));
      if (signalledProject && signalledJobRun?.auditEventId) {
        const [event] = await db
          .select()
          .from(auditEventsTable)
          .where(eq(auditEventsTable.id, signalledJobRun.auditEventId));
        if (event) {
          await emitJobCompletionNotification({
            project: signalledProject,
            auditEvent: event,
            outcome,
            jobRunId: signalledJobRun.id,
            initiatedBy: signalledJobRun.initiatedBy,
          }).catch((err) =>
            logger.error({ err, projectId }, "emitJobCompletionNotification failed (non-fatal)"),
          );
        }
      }
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    const rejectionReason = error instanceof AuditRejectionError ? message : undefined;
    logger.error({ err: error, projectId }, "project audit failed");
    const [failedProject] = await db
      .update(projectsTable)
      .set({ status: "failed", error: message, rejectionReason })
      .where(eq(projectsTable.id, projectId))
      .returning();
    await db
      .update(sourcesTable)
      .set({ status: "failed" })
      .where(and(eq(sourcesTable.id, project.sourceId), ne(sourcesTable.status, "archived")));
    const failureEvent = await recordAuditEvent({
      action: "project.audit_failed",
      entityType: "project",
      entityId: projectId,
      metadata: { error: message },
    });
    await markJobRunTerminal({
      jobRunId: jobRun.id,
      status: "FAILED",
      auditEventId: failureEvent.id,
      errorMessage: message,
    });
    await emitJobCompletionNotification({
      project: failedProject,
      auditEvent: failureEvent,
      outcome: "failed",
      errorMessage: message,
      jobRunId: jobRun.id,
      initiatedBy: jobRun.initiatedBy,
    }).catch((err) =>
      logger.error({ err, projectId }, "emitJobCompletionNotification failed (non-fatal)"),
    );
  }
}

/** Thrown for real, specific capacity/security rejections (never a bare file-count check). */
export class AuditRejectionError extends Error {}

/**
 * Runs once an audit (full audit, re-audit, analyze-changes, or
 * re-evaluate) has reached COMPLETE. Recomputes commercialization-readiness
 * for every invention whose score has gone stale since the last computation
 * — this used to require a founder to separately visit the Invention
 * Registry and click "Recompute stale scores"; now it's part of finishing
 * an audit, since there's no real decision involved in refreshing a
 * rule-based score. Failures here are logged, never rethrown — a cascade
 * hiccup must not flip an otherwise-successful audit to "failed".
 */
/**
 * All 4 cascade steps run through the same `cascadeStep` wrapper so each is
 * (a) individually checkpointed — a failure in one step is isolated and
 * independently retryable, never abandoning the steps after it — and
 * (b) idempotent-by-cache — re-running an already-SUCCEEDED step with the
 * same input is skipped rather than redone. Previously only 2 of these 4
 * steps had failure isolation at all (see docs/GRANULAR_CHECKPOINT_AUDIT.md
 * §1); `backfillProjectImpactGraph`/`invalidateFromChangeSet` used to run
 * *before* this function, outside any try/catch, and are now unified here.
 */
async function cascadeStep(
  jobRunId: string | null,
  projectId: string,
  stepName: string,
  input: unknown,
  work: () => Promise<unknown>,
): Promise<void> {
  const identity = {
    jobRunId,
    projectId,
    phase: "CLEANUP",
    unitType: "cascade_step",
    unitKey: stepName,
    analysisVersion: projectId,
  };
  try {
    const { reused, result } = await withCheckpoint(identity, input, async () => ({ result: await work() }));
    logger.info({ projectId, stepName, reused }, "post-audit cascade step finished");
    void result;
  } catch (error) {
    // Never rethrow — a cascade hiccup must not flip an otherwise-
    // successful audit to "failed". The FAILED checkpoint written by
    // withCheckpoint is what makes this step individually retryable later
    // (e.g. via "Retry Failed Units"), instead of silently swallowed.
    logger.error({ err: error, projectId, stepName }, `post-audit cascade step "${stepName}" failed (non-fatal, isolated)`);
  }
}

async function runPostAuditCascade(projectId: string, jobRunId: string | null = null): Promise<void> {
  await cascadeStep(jobRunId, projectId, "impact_graph_backfill", { projectId }, () =>
    backfillProjectImpactGraph(projectId),
  );

  await cascadeStep(jobRunId, projectId, "invalidate_from_change_set", { projectId }, () =>
    invalidateFromChangeSet(projectId),
  );

  await cascadeStep(jobRunId, projectId, "readiness_sweep", { trigger: "audit_cascade" }, () =>
    sweepStaleReadinessScores({ trigger: "audit_cascade" }),
  );

  // Scoped, graph-traceable recompute layer (Phase 5): resolves the
  // invalidation tickets `invalidateFromChangeSet` opened above by
  // recomputing exactly those entities — never the whole registry. This is
  // additive to (not a replacement for) the full sweep above: readiness
  // scores can also go stale from causes the graph doesn't model yet
  // (a direct invention edit, a new validation record, a new duplicate
  // comparison — none of which are file changes), and the full sweep is
  // what still catches those. See docs/INVALIDATION_ENGINE_REPORT.md.
  await cascadeStep(jobRunId, projectId, "invalidated_readiness_recompute", {}, () =>
    recomputeInvalidatedReadinessScores({}),
  );
  await cascadeStep(jobRunId, projectId, "invalidated_publication_recompute", {}, () =>
    recomputeInvalidatedPublicationCandidates({}),
  );
}

/**
 * Re-Evaluate: reruns the comparison/report phases using only the
 * previously retained intelligence (inventory + text samples), without
 * touching the raw archive. Works even after the raw bytes have been
 * deleted under ephemeral retention.
 */
async function runReEvaluate(project: Project, source: Source, jobRun: JobRun): Promise<void> {
  const previous = project.previousVersionId
    ? (
        await db
          .select()
          .from(projectsTable)
          .where(eq(projectsTable.id, project.previousVersionId))
      )[0]
    : undefined;
  const retained = previous?.retainedIntelligence as RetainedIntelligence | undefined;
  if (!retained) {
    throw new Error(
      "No retained intelligence is available from the previous version to re-evaluate against",
    );
  }

  await db
    .update(projectsTable)
    .set({ currentPhase: "MECHANISM_EXTRACTION" })
    .where(eq(projectsTable.id, project.id));
  await setSourcePhaseStatus(source.id, "MECHANISM_EXTRACTION");
  await syncPhaseAndCheckControl({
    jobRunId: jobRun.id,
    lastCompletedPhase: null,
    currentPhase: "MECHANISM_EXTRACTION",
  });

  const reevalMechanismCkptBase = {
    jobRunId: jobRun.id,
    projectId: project.id,
    phase: "MECHANISM_EXTRACTION",
    analysisVersion: project.id,
  } as const;

  await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
  const { result: architectureSummary } = await withCheckpoint(
    { ...reevalMechanismCkptBase, unitType: "architecture_summary", unitKey: "main" },
    { textSampleCount: retained.textSamples.length },
    async () => ({
      result: await summarizeArchitecture({
        projectName: project.name,
        inventory: retained.inventory,
        textSamples: retained.textSamples,
      }),
    }),
  );

  await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
  const { result: codeSymbols } = await withCheckpoint(
    { ...reevalMechanismCkptBase, unitType: "symbol_extraction", unitKey: "main" },
    { textSampleCount: retained.textSamples.length },
    async () => ({ result: await extractCodeSymbols({ projectName: project.name, textSamples: retained.textSamples }) }),
  );

  await checkPauseOrCancelMidPhase(jobRun.id, "MECHANISM_EXTRACTION");
  const { result: architectureComponents } = await withCheckpoint(
    { ...reevalMechanismCkptBase, unitType: "component_mapping", unitKey: "main" },
    { symbolCount: codeSymbols.length },
    async () => ({ result: await mapArchitectureComponents({ projectName: project.name, symbols: codeSymbols }) }),
  );
  await persistCodeIntelligence({
    projectId: project.id,
    sourceId: source.id,
    symbols: codeSymbols,
    components: architectureComponents,
  });

  await db
    .update(projectsTable)
    .set({ currentPhase: "INVENTION_COMPARISON" })
    .where(eq(projectsTable.id, project.id));
  await setSourcePhaseStatus(source.id, "INVENTION_COMPARISON");
  await syncPhaseAndCheckControl({
    jobRunId: jobRun.id,
    lastCompletedPhase: "MECHANISM_EXTRACTION",
    currentPhase: "INVENTION_COMPARISON",
  });

  const reevalComparisonCkptBase = {
    jobRunId: jobRun.id,
    projectId: project.id,
    phase: "INVENTION_COMPARISON",
    analysisVersion: project.id,
  } as const;

  await checkPauseOrCancelMidPhase(jobRun.id, "INVENTION_COMPARISON");
  const { result: candidates } = await withCheckpoint(
    { ...reevalComparisonCkptBase, unitType: "candidate_extraction", unitKey: "main" },
    { textSampleCount: retained.textSamples.length },
    async () => ({
      result: await extractCandidatesFromCode({ projectName: project.name, textSamples: retained.textSamples }),
    }),
  );
  const existingInventions = await db.select().from(inventionsTable);
  const duplicateMatches = findNearestInventionMatches(
    candidates.map((c) => c.title),
    existingInventions,
  );

  let evidenceCount = 0;
  let candidatesPersisted = 0;
  let candidatesFailed = 0;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    await checkPauseOrCancelMidPhase(jobRun.id, "INVENTION_COMPARISON");
    const unitIdentity = {
      ...reevalComparisonCkptBase,
      unitType: "candidate_persist",
      unitKey: `${i}:${candidate.title}`,
    };
    const candidateInput = { title: candidate.title, description: candidate.description, evidenceCount: candidate.evidence.length };
    const existingUnit = await findCheckpoint(unitIdentity);
    if (isCheckpointReusable(existingUnit, candidateInput)) {
      const cached = existingUnit.payload as { evidenceCount: number } | null;
      evidenceCount += cached?.evidenceCount ?? 0;
      candidatesPersisted++;
      continue;
    }
    try {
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
      let candidateEvidenceCount = 0;
      for (const ev of candidate.evidence) {
        await db.insert(evidenceItemsTable).values({
          id: newId("ev"),
          candidateId: row.id,
          sourceId: source.id,
          locator: { file: ev.file },
          excerpt: ev.excerpt,
          sourceSha256: source.sha256,
        });
        candidateEvidenceCount++;
      }
      evidenceCount += candidateEvidenceCount;
      candidatesPersisted++;
      await recordCheckpointResult(unitIdentity, candidateInput, { candidateId: row.id, evidenceCount: candidateEvidenceCount }, row.id);
    } catch (error) {
      candidatesFailed++;
      const message = error instanceof Error ? error.message : String(error);
      await recordCheckpointFailure(unitIdentity, candidateInput, message);
      logger.error({ err: message, projectId: project.id, candidateTitle: candidate.title }, "candidate persistence failed (isolated, continuing)");
    }
  }

  if (candidatesFailed > 0) {
    logger.warn(
      { projectId: project.id, candidatesFailed },
      "re-evaluate: some candidates failed to persist and can be retried individually",
    );
  }

  await db
    .update(projectsTable)
    .set({
      status: "completed",
      currentPhase: "COMPLETE",
      fileCount: retained.inventory.length,
      totalSizeBytes: retained.totalUncompressedBytes,
      architectureSummary,
      dbApiMap: { signals: retained.dbApiSignals },
      securityFindings: retained.securityFindings,
      duplicateMatches,
      retainedIntelligence: retained,
      evidenceCount,
      candidateCount: candidatesPersisted,
      sourceHashAtAnalysis: previous?.sourceHashAtAnalysis,
    })
    .where(eq(projectsTable.id, project.id));
  await setSourcePhaseStatus(source.id, "COMPLETE");

  const reevaluatedEvent = await recordAuditEvent({
    action: "project.reevaluated",
    entityType: "project",
    entityId: project.id,
    metadata: { candidateCount: candidatesPersisted, basedOnVersion: previous?.id },
  });

  await runPostAuditCascade(project.id, jobRun.id);

  await markJobRunTerminal({
    jobRunId: jobRun.id,
    status: "COMPLETED",
    auditEventId: reevaluatedEvent.id,
    filesProcessed: retained.inventory.length,
    evidenceCreated: evidenceCount,
    candidatesCreated: candidatesPersisted,
  });

  const [finalReevaluatedProject] = await db.select().from(projectsTable).where(eq(projectsTable.id, project.id));
  if (finalReevaluatedProject) {
    await emitJobCompletionNotification({
      project: finalReevaluatedProject,
      auditEvent: reevaluatedEvent,
      outcome: "completed",
      jobRunId: jobRun.id,
      initiatedBy: jobRun.initiatedBy,
    }).catch((err) =>
      logger.error({ err, projectId: project.id }, "emitJobCompletionNotification failed (non-fatal)"),
    );
  }
}

function findDuplicateHashes(inventory: FileInventoryEntry[]): string[] {
  const seen = new Map<string, string>();
  const notes: string[] = [];
  for (const entry of inventory) {
    if (!entry.sha256) continue;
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
  textSamples: TextSample[];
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

interface ProposedCodeSymbol {
  file: string;
  symbolType: string;
  name: string;
  description: string;
  excerpt: string;
}

/**
 * Grounded, citable code-symbol extraction — the structured counterpart to
 * summarizeArchitecture()'s free-text summary. Every symbol must cite a real
 * file + excerpt from the corpus. Returns an empty array (never a fabricated
 * one) when there is no AI key or no text samples, matching the degrade
 * pattern used by extractCandidatesFromCode().
 */
export async function extractCodeSymbols(params: {
  projectName: string;
  textSamples: TextSample[];
}): Promise<ProposedCodeSymbol[]> {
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
            "You are a senior software architect performing a static, read-only " +
            "review of an uploaded codebase. Identify the notable code symbols " +
            "that are actually present in the provided excerpts, and classify " +
            "each into the MOST SPECIFIC category that genuinely applies:\n" +
            "- module: a file/namespace-level grouping of code\n" +
            "- class: a class definition\n" +
            "- function: a standalone function/method\n" +
            "- component: a UI component (e.g. React/Vue component)\n" +
            "- api_endpoint: an HTTP route/handler\n" +
            "- db_schema: a database table/schema/model definition\n" +
            "- queue: a message/job queue producer or consumer (e.g. SQS, " +
            "BullMQ, RabbitMQ, Kafka topic handler)\n" +
            "- event: an event emitter/listener or pub-sub handler (e.g. " +
            "EventEmitter, webhook receiver, domain event)\n" +
            "- workflow_state_machine: a multi-step workflow, saga, or " +
            "explicit state machine (e.g. XState, step functions, a phase " +
            "pipeline)\n" +
            "- policy_engine: authorization/business-rule/policy evaluation " +
            "logic (e.g. RBAC checks, feature-flag gating, rule engines)\n" +
            "- ai_agent: an autonomous or semi-autonomous AI agent " +
            "orchestration unit (an LLM-driven loop that plans/acts, not a " +
            "single one-shot prompt call)\n" +
            "- tool_call: a discrete tool/function invocation exposed to or " +
            "made by an AI system (e.g. a function-calling tool definition)\n" +
            "- deployment: infrastructure/deployment configuration or CI/CD " +
            "pipeline definitions\n" +
            "- other: anything notable that doesn't fit the above\n" +
            "Only use a specific category (queue, event, workflow_state_machine, " +
            "policy_engine, ai_agent, tool_call, deployment) when the excerpt " +
            "genuinely demonstrates that pattern — do not force-fit ordinary " +
            "code into these categories, and do not report a category just " +
            "because the project might plausibly have one. Every symbol must " +
            "cite the exact file and a verbatim excerpt it was found in — " +
            "never invent a symbol that isn't shown. If nothing qualifies, " +
            "return an empty array. Respond with strict JSON: " +
            '{"symbols":[{"file":string,"symbolType":' +
            '"module"|"class"|"function"|"component"|"api_endpoint"|"db_schema"' +
            '|"queue"|"event"|"workflow_state_machine"|"policy_engine"|"ai_agent"' +
            '|"tool_call"|"deployment"|"other",' +
            '"name":string,"description":string,"excerpt":string}]}',
        },
        { role: "user", content: `Project: ${params.projectName}\n\n${sample}` },
      ],
      response_format: { type: "json_object" },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) return [];
    const parsed = JSON.parse(content) as { symbols?: ProposedCodeSymbol[] };
    return (parsed.symbols ?? []).filter(
      (s) => s.file && s.name && s.description && s.excerpt,
    );
  } catch (error) {
    logger.warn({ err: error }, "code symbol extraction skipped");
    return [];
  }
}

interface ProposedArchitectureComponent {
  layer: string;
  name: string;
  description: string;
  evidenceSymbolNames: string[];
}

/**
 * Groups already-extracted code symbols into architecture components
 * (frontend/backend/database/integration/infra layers). Evidence links are
 * restricted to symbol names that were actually extracted in this run, so a
 * component can never point at fabricated evidence.
 */
async function mapArchitectureComponents(params: {
  projectName: string;
  symbols: ProposedCodeSymbol[];
}): Promise<ProposedArchitectureComponent[]> {
  if (!process.env.AI_INTEGRATIONS_OPENAI_API_KEY || params.symbols.length === 0) {
    return [];
  }
  try {
    const { openai } = await import("@workspace/integrations-openai-ai-server");
    const symbolList = params.symbols
      .slice(0, 60)
      .map((s) => `- [${s.symbolType}] ${s.name} (${s.file}): ${s.description}`)
      .join("\n");

    const response = await openai.chat.completions.create({
      model: "gpt-5.4",
      max_completion_tokens: 3000,
      messages: [
        {
          role: "system",
          content:
            "You are a senior software architect. Group the following already-" +
            "extracted, verified code symbols into higher-level architecture " +
            "components (e.g. 'Auth API', 'React dashboard shell', 'Postgres " +
            "schema'). Each component's evidenceSymbolNames must be an exact " +
            "subset of the symbol names given below — never invent a name not " +
            "in the list, and never fabricate a component with no symbols. " +
            'Respond with strict JSON: {"components":[{"layer":' +
            '"frontend"|"backend"|"database"|"integration"|"infra"|"other",' +
            '"name":string,"description":string,"evidenceSymbolNames":string[]}]}',
        },
        { role: "user", content: `Project: ${params.projectName}\n\nSymbols:\n${symbolList}` },
      ],
      response_format: { type: "json_object" },
    });

    const content = response.choices[0]?.message?.content;
    if (!content) return [];
    const parsed = JSON.parse(content) as { components?: ProposedArchitectureComponent[] };
    const knownNames = new Set(params.symbols.map((s) => s.name));
    return (parsed.components ?? [])
      .filter((c) => c.name && c.description && c.evidenceSymbolNames?.length)
      .map((c) => ({
        ...c,
        evidenceSymbolNames: c.evidenceSymbolNames.filter((n) => knownNames.has(n)),
      }))
      .filter((c) => c.evidenceSymbolNames.length > 0);
  } catch (error) {
    logger.warn({ err: error }, "architecture component mapping skipped");
    return [];
  }
}

/**
 * Persists grounded code symbols + architecture components for a project.
 * Idempotent-ish for re-runs: since projects are versioned (each re-audit/
 * re-evaluate creates a new project row), rows are simply inserted against
 * the current project id — no cross-version cleanup needed.
 */
async function persistCodeIntelligence(params: {
  projectId: string;
  sourceId: string;
  symbols: ProposedCodeSymbol[];
  components: ProposedArchitectureComponent[];
}): Promise<void> {
  const nameToId = new Map<string, string>();
  for (const s of params.symbols) {
    const [row] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: params.projectId,
        sourceId: params.sourceId,
        filePath: s.file,
        symbolType: s.symbolType || "other",
        name: s.name,
        description: s.description,
        excerpt: s.excerpt,
      })
      .returning();
    nameToId.set(s.name, row.id);
  }

  for (const c of params.components) {
    const evidenceSymbolIds = c.evidenceSymbolNames
      .map((n) => nameToId.get(n))
      .filter((id): id is string => Boolean(id));
    if (evidenceSymbolIds.length === 0) continue;
    await db.insert(architectureComponentsTable).values({
      id: newId("arch"),
      projectId: params.projectId,
      layer: c.layer || "other",
      name: c.name,
      description: c.description,
      evidenceSymbolIds,
    });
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
  textSamples: TextSample[];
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
