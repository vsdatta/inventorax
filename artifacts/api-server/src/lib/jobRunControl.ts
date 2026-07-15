import { eq } from "drizzle-orm";
import { db, jobRunsTable, projectsTable, type JobRun, type JobRunStatus } from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { logger } from "./logger";
import { carryForwardSucceededCheckpoints, listCheckpointsForJobRun } from "./jobCheckpoints";

/** Checkpoint unit types that represent a real AI call — used to compute
 * the measured "AI calls avoided" metric on resume/retry from the actual
 * carried-forward checkpoint rows, never an estimate. */
const AI_CALL_UNIT_TYPES = new Set([
  "architecture_summary",
  "symbol_extraction",
  "component_mapping",
  "incremental_code_intelligence",
  "candidate_extraction",
]);

/**
 * The 8 pipeline phases in execution order (mirrors PHASES in
 * projectAudit.ts — kept as a separate literal list here rather than
 * imported, since importing from projectAudit.ts would create a cycle
 * with this module). Used only to compute a 0-100 progressPercent.
 */
export const JOB_RUN_PHASES = [
  "ARCHIVE_INVENTORY",
  "FILE_CLASSIFICATION",
  "HIGH_PRIORITY_EXTRACTION",
  "MECHANISM_EXTRACTION",
  "INVENTION_COMPARISON",
  "REPORT_GENERATION",
  "CLEANUP",
  "COMPLETE",
] as const;

export function progressPercentForPhase(phase: string | null | undefined): number {
  if (!phase) return 0;
  const idx = JOB_RUN_PHASES.indexOf(phase as (typeof JOB_RUN_PHASES)[number]);
  if (idx < 0) return 0;
  return Math.round((idx / (JOB_RUN_PHASES.length - 1)) * 100);
}

/**
 * Thrown by `checkPauseOrCancel` to cleanly unwind `runProjectAudit`/
 * `runReEvaluate` out of the middle of the pipeline when a pause or cancel
 * was requested. The pipeline's outer catch block must special-case these
 * (see projectAudit.ts) — they are NOT failures and must never flip
 * `projects.status` to "failed" or emit an ANALYSIS_FAILED notification.
 */
export class JobPausedSignal extends Error {
  constructor(readonly jobRunId: string) {
    super("job run paused at a phase boundary");
  }
}
export class JobCancelledSignal extends Error {
  constructor(readonly jobRunId: string) {
    super("job run cancelled at a phase boundary");
  }
}

/**
 * Creates the job_runs row for a new analysis attempt. Called from every
 * job-starting route (create project, reaudit, reevaluate, analyze-changes)
 * so every execution — going forward — has a real initiator captured
 * before it starts, never after.
 */
export async function createJobRun(params: {
  projectId: string;
  sourceId: string;
  initiatedBy: string;
  analysisMode: "full_rebuild" | "changes_only" | "re_evaluate";
  retryOfJobRunId?: string;
  resumedFromJobRunId?: string;
}): Promise<JobRun> {
  const [row] = await db
    .insert(jobRunsTable)
    .values({
      id: newId("jobrun"),
      projectId: params.projectId,
      sourceId: params.sourceId,
      initiatedBy: params.initiatedBy,
      analysisMode: params.analysisMode,
      status: "QUEUED",
      retryOfJobRunId: params.retryOfJobRunId ?? null,
      resumedFromJobRunId: params.resumedFromJobRunId ?? null,
    })
    .returning();
  return row;
}

/** The single open (non-terminal) job_run for a project, if any — used by
 * runProjectAudit to find the run record it should update as it executes. */
export async function getOpenJobRunForProject(projectId: string): Promise<JobRun | undefined> {
  const rows = await db.select().from(jobRunsTable).where(eq(jobRunsTable.projectId, projectId));
  const open = rows
    .filter((r) => r.status === "QUEUED" || r.status === "RUNNING" || r.status === "PAUSED")
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return open[0];
}

/**
 * Safety net for projects created before this feature shipped, or any
 * legacy code path that calls runProjectAudit without a job_run already
 * existing: lazily create one with initiatedBy "UNKNOWN" rather than
 * crashing or silently skipping ownership tracking. Marked `backfilled`
 * so it's distinguishable from a real live-captured run.
 */
export async function getOrCreateJobRunForProject(params: {
  projectId: string;
  sourceId: string;
  analysisMode: "full_rebuild" | "changes_only" | "re_evaluate";
}): Promise<JobRun> {
  const existing = await getOpenJobRunForProject(params.projectId);
  if (existing) return existing;
  logger.warn(
    { projectId: params.projectId },
    "runProjectAudit started with no job_run row — creating an UNKNOWN-initiator fallback (legacy caller)",
  );
  const [row] = await db
    .insert(jobRunsTable)
    .values({
      id: newId("jobrun"),
      projectId: params.projectId,
      sourceId: params.sourceId,
      initiatedBy: "UNKNOWN",
      analysisMode: params.analysisMode,
      status: "QUEUED",
      backfilled: true,
    })
    .returning();
  return row;
}

export async function markJobRunRunning(jobRunId: string): Promise<void> {
  await db
    .update(jobRunsTable)
    .set({ status: "RUNNING", startedAt: new Date(), pauseRequested: false, cancelRequested: false })
    .where(eq(jobRunsTable.id, jobRunId));
}

/** Called at every phase transition in the pipeline to sync progress AND
 * to cooperatively honor a pending pause/cancel request. Throws to unwind
 * the pipeline when one is pending — callers must let the throw propagate. */
export async function syncPhaseAndCheckControl(params: {
  jobRunId: string;
  lastCompletedPhase: string | null;
  currentPhase: string;
  filesProcessed?: number;
  filesSkipped?: number;
  warningCount?: number;
  evidenceCreated?: number;
  candidatesCreated?: number;
}): Promise<void> {
  const { jobRunId, lastCompletedPhase, currentPhase } = params;
  const [row] = await db
    .update(jobRunsTable)
    .set({
      currentPhase,
      lastCompletedPhase,
      progressPercent: progressPercentForPhase(lastCompletedPhase ?? currentPhase),
      checkpointData: { resumePhase: currentPhase },
      ...(params.filesProcessed !== undefined ? { filesProcessed: params.filesProcessed } : {}),
      ...(params.filesSkipped !== undefined ? { filesSkipped: params.filesSkipped } : {}),
      ...(params.warningCount !== undefined ? { warningCount: params.warningCount } : {}),
      ...(params.evidenceCreated !== undefined ? { evidenceCreated: params.evidenceCreated } : {}),
      ...(params.candidatesCreated !== undefined ? { candidatesCreated: params.candidatesCreated } : {}),
    })
    .where(eq(jobRunsTable.id, jobRunId))
    .returning();
  if (!row) return;

  if (row.cancelRequested) {
    await transitionToPaused(row, currentPhase, "cancelled");
    throw new JobCancelledSignal(jobRunId);
  }
  if (row.pauseRequested) {
    await transitionToPaused(row, currentPhase, "paused");
    throw new JobPausedSignal(jobRunId);
  }
}

async function transitionToPaused(row: JobRun, resumePhase: string, kind: "paused" | "cancelled"): Promise<void> {
  const now = new Date();
  const event = await recordAuditEvent({
    actorUserId: row.initiatedBy === "SYSTEM" || row.initiatedBy === "UNKNOWN" ? null : row.initiatedBy,
    action: kind === "paused" ? "job_run.paused" : "job_run.cancelled",
    entityType: "job_run",
    entityId: row.id,
    metadata: { projectId: row.projectId, resumePhase },
  });
  await db
    .update(jobRunsTable)
    .set(
      kind === "paused"
        ? { status: "PAUSED", pausedAt: now, auditEventId: event.id }
        : { status: "CANCELLED", cancelledAt: now, auditEventId: event.id },
    )
    .where(eq(jobRunsTable.id, row.id));
  // Keep the backward-compatible `projects.status` path in lockstep — a
  // paused/cancelled job_run must be visible on the project row too,
  // without ever touching `currentPhase` (it already correctly names the
  // phase to resume into, written by the last syncPhaseAndCheckControl call).
  await db
    .update(projectsTable)
    .set({ status: kind })
    .where(eq(projectsTable.id, row.projectId));
}

/**
 * Lighter-weight pause/cancel check than `syncPhaseAndCheckControl` — used
 * *inside* a phase, between atomic checkpointed units (e.g. before each AI
 * call, between candidates), where we do NOT want to advance
 * `currentPhase`/`lastCompletedPhase` (we're still mid-phase; the last
 * phase-boundary sync already recorded the correct resume phase). Throws
 * the same signals as `syncPhaseAndCheckControl` on a pending request.
 */
export async function checkPauseOrCancelMidPhase(jobRunId: string, currentPhase: string): Promise<void> {
  const [row] = await db.select().from(jobRunsTable).where(eq(jobRunsTable.id, jobRunId));
  if (!row) return;
  if (row.cancelRequested) {
    await transitionToPaused(row, currentPhase, "cancelled");
    throw new JobCancelledSignal(jobRunId);
  }
  if (row.pauseRequested) {
    await transitionToPaused(row, currentPhase, "paused");
    throw new JobPausedSignal(jobRunId);
  }
}

export async function requestPause(jobRunId: string): Promise<JobRun | undefined> {
  const [row] = await db
    .update(jobRunsTable)
    .set({ pauseRequested: true })
    .where(eq(jobRunsTable.id, jobRunId))
    .returning();
  return row;
}

export async function requestCancel(jobRunId: string): Promise<JobRun | undefined> {
  const [row] = await db
    .update(jobRunsTable)
    .set({ cancelRequested: true })
    .where(eq(jobRunsTable.id, jobRunId))
    .returning();
  return row;
}

/** Immediately cancels a job_run that is not currently executing (QUEUED or
 * already PAUSED) — there is no running loop to cooperatively signal, so the
 * transition happens synchronously in the request handler instead. */
export async function cancelNonRunningJobRun(row: JobRun): Promise<JobRun> {
  const event = await recordAuditEvent({
    action: "job_run.cancelled",
    entityType: "job_run",
    entityId: row.id,
    metadata: { projectId: row.projectId, fromStatus: row.status },
  });
  const [updated] = await db
    .update(jobRunsTable)
    .set({ status: "CANCELLED", cancelledAt: new Date(), auditEventId: event.id })
    .where(eq(jobRunsTable.id, row.id))
    .returning();
  return updated;
}

export async function markJobRunTerminal(params: {
  jobRunId: string;
  status: JobRunStatus;
  auditEventId?: string;
  errorMessage?: string | null;
  reportObjectPath?: string | null;
  warningCount?: number;
  filesProcessed?: number;
  filesSkipped?: number;
  evidenceCreated?: number;
  candidatesCreated?: number;
}): Promise<void> {
  const now = new Date();
  const timestampField: Partial<Record<string, Date>> =
    params.status === "COMPLETED" || params.status === "COMPLETED_WITH_WARNINGS"
      ? { completedAt: now }
      : params.status === "FAILED"
        ? { failedAt: now }
        : params.status === "CANCELLED"
          ? { cancelledAt: now }
          : {};
  await db
    .update(jobRunsTable)
    .set({
      status: params.status,
      currentPhase: "COMPLETE",
      progressPercent: 100,
      ...timestampField,
      ...(params.auditEventId ? { auditEventId: params.auditEventId } : {}),
      ...(params.errorMessage !== undefined ? { errorMessage: params.errorMessage } : {}),
      ...(params.reportObjectPath !== undefined ? { reportObjectPath: params.reportObjectPath } : {}),
      ...(params.warningCount !== undefined ? { warningCount: params.warningCount } : {}),
      ...(params.filesProcessed !== undefined ? { filesProcessed: params.filesProcessed } : {}),
      ...(params.filesSkipped !== undefined ? { filesSkipped: params.filesSkipped } : {}),
      ...(params.evidenceCreated !== undefined ? { evidenceCreated: params.evidenceCreated } : {}),
      ...(params.candidatesCreated !== undefined ? { candidatesCreated: params.candidatesCreated } : {}),
    })
    .where(eq(jobRunsTable.id, params.jobRunId));
}

/**
 * Resume: preserves the paused row forever (immutable ledger) and creates a
 * NEW job_run row that continues the SAME project from the paused run's
 * checkpoint. Sets project.status back to "running" (see caller) so the
 * existing `resuming` detection in runProjectAudit picks it up and — for
 * the HIGH_PRIORITY_EXTRACTION phase specifically — skips batches already
 * checkpointed in `project_batches`, which is where the real cost lives.
 */
export interface CarryForwardMetrics {
  unitsReused: number;
  aiCallsAvoided: number;
  unitsPendingOrFailed: number;
}

/** Measures (never estimates) what resuming/retrying this exact job run
 * will save, purely from the checkpoint rows that already exist for it —
 * called AFTER `carryForwardSucceededCheckpoints` has copied SUCCEEDED
 * rows into the new run, so `listCheckpointsForJobRun(newRunId)` reflects
 * exactly the units that will be skipped vs. the units still pending. */
async function measureCarryForward(newJobRunId: string): Promise<CarryForwardMetrics> {
  const rows = await listCheckpointsForJobRun(newJobRunId);
  const succeeded = rows.filter((r) => r.status === "SUCCEEDED");
  return {
    unitsReused: succeeded.length,
    aiCallsAvoided: succeeded.filter((r) => AI_CALL_UNIT_TYPES.has(r.unitType)).length,
    unitsPendingOrFailed: rows.length - succeeded.length,
  };
}

export async function createResumeJobRun(pausedRun: JobRun): Promise<{ jobRun: JobRun; metrics: CarryForwardMetrics }> {
  const jobRun = await createJobRun({
    projectId: pausedRun.projectId,
    sourceId: pausedRun.sourceId,
    initiatedBy: pausedRun.initiatedBy,
    analysisMode: pausedRun.analysisMode as "full_rebuild" | "changes_only" | "re_evaluate",
    resumedFromJobRunId: pausedRun.id,
  });
  await carryForwardSucceededCheckpoints(pausedRun.id, jobRun.id);
  const metrics = await measureCarryForward(jobRun.id);
  return { jobRun, metrics };
}

/**
 * Retry Failed Stage: checkpoint-compatible only when the failed run got
 * at least through HIGH_PRIORITY_EXTRACTION (the batched/checkpointed,
 * expensive phase) OR never needed it at all (re_evaluate mode, which has
 * no ZIP-dependent phase). Anything earlier means the cheap-but-mandatory
 * inventory/classification phases never finished, so there is nothing
 * meaningfully "downstream-only" to retry — a Full Rebuild is recommended
 * instead rather than silently redoing a near-total restart under the
 * "retry" label.
 */
export function isStageRetryCompatible(failedRun: Pick<JobRun, "lastCompletedPhase" | "analysisMode">): boolean {
  if (failedRun.analysisMode === "re_evaluate") return true;
  const reachedIndex = failedRun.lastCompletedPhase
    ? JOB_RUN_PHASES.indexOf(failedRun.lastCompletedPhase as (typeof JOB_RUN_PHASES)[number])
    : -1;
  const highPriorityIndex = JOB_RUN_PHASES.indexOf("HIGH_PRIORITY_EXTRACTION");
  return reachedIndex >= highPriorityIndex;
}

export async function createRetryJobRun(failedRun: JobRun): Promise<{ jobRun: JobRun; metrics: CarryForwardMetrics }> {
  const jobRun = await createJobRun({
    projectId: failedRun.projectId,
    sourceId: failedRun.sourceId,
    initiatedBy: failedRun.initiatedBy,
    analysisMode: failedRun.analysisMode as "full_rebuild" | "changes_only" | "re_evaluate",
    retryOfJobRunId: failedRun.id,
  });
  await carryForwardSucceededCheckpoints(failedRun.id, jobRun.id);
  const metrics = await measureCarryForward(jobRun.id);
  return { jobRun, metrics };
}

/**
 * The 5 explicit conditions (spec) under which a resume/retry must be
 * blocked and Full Rebuild recommended instead of a silent partial/corrupt
 * continuation. Checked in addition to (not instead of) the existing
 * `isStageRetryCompatible` phase-reachability gate.
 */
export interface FullRebuildCheck {
  recommend: boolean;
  reasons: string[];
}

export async function checkFullRebuildRequired(params: {
  run: Pick<JobRun, "id" | "projectId">;
  currentSourceHash?: string | null;
  runSourceHashAtStart?: string | null;
  rawDeletedAt?: Date | null;
  analysisMode: string;
}): Promise<FullRebuildCheck> {
  const reasons: string[] = [];

  // 1. Hash mismatch: the source content this run/checkpoints were built
  // against no longer matches the source's current content.
  if (
    params.currentSourceHash &&
    params.runSourceHashAtStart &&
    params.currentSourceHash !== params.runSourceHashAtStart
  ) {
    reasons.push("Source content hash has changed since this run started (hash mismatch).");
  }

  // 2. Incompatible source revision / 5. missing raw data: the raw archive
  // was deleted and this isn't a re_evaluate (which never needs it).
  if (params.rawDeletedAt && params.analysisMode !== "re_evaluate") {
    reasons.push("The raw archive for this source was deleted (ephemeral retention) and this analysis mode requires it.");
  }

  // 3. Corrupt checkpoint: any checkpoint row that is SUCCEEDED but has no
  // inputHash/outputHash or an unparsable payload is untrustworthy — its
  // reuse can silently propagate corrupted intermediate state.
  const checkpoints = await listCheckpointsForJobRun(params.run.id);
  const corrupt = checkpoints.filter(
    (c) => c.status === "SUCCEEDED" && (!c.inputHash || !c.outputHash || c.payload === null),
  );
  if (corrupt.length > 0) {
    reasons.push(`${corrupt.length} checkpoint(s) are missing required hash/payload data (corrupt checkpoint).`);
  }

  // 4. Inconsistent dependency graph: a later-phase unit (e.g.
  // candidate_persist) succeeded while its upstream unit
  // (candidate_extraction) is not itself SUCCEEDED — the checkpoint
  // record contradicts the pipeline's own dependency order.
  const byUnitType = new Map(checkpoints.map((c) => [c.unitType, c] as const));
  const dependencyPairs: Array<[string, string]> = [
    ["candidate_persist", "candidate_extraction"],
    ["component_mapping", "symbol_extraction"],
  ];
  for (const [downstream, upstream] of dependencyPairs) {
    const hasDownstreamSuccess = checkpoints.some((c) => c.unitType === downstream && c.status === "SUCCEEDED");
    const upstreamRow = byUnitType.get(upstream);
    if (hasDownstreamSuccess && upstreamRow?.status !== "SUCCEEDED") {
      reasons.push(`"${downstream}" checkpoints succeeded without a corresponding successful "${upstream}" (inconsistent dependency graph).`);
    }
  }

  return { recommend: reasons.length > 0, reasons };
}
