import { eq } from "drizzle-orm";
import { db, jobRunsTable, projectsTable, type JobRun, type JobRunStatus } from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { logger } from "./logger";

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
export async function createResumeJobRun(pausedRun: JobRun): Promise<JobRun> {
  return createJobRun({
    projectId: pausedRun.projectId,
    sourceId: pausedRun.sourceId,
    initiatedBy: pausedRun.initiatedBy,
    analysisMode: pausedRun.analysisMode as "full_rebuild" | "changes_only" | "re_evaluate",
    resumedFromJobRunId: pausedRun.id,
  });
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

export async function createRetryJobRun(failedRun: JobRun): Promise<JobRun> {
  return createJobRun({
    projectId: failedRun.projectId,
    sourceId: failedRun.sourceId,
    initiatedBy: failedRun.initiatedBy,
    analysisMode: failedRun.analysisMode as "full_rebuild" | "changes_only" | "re_evaluate",
    retryOfJobRunId: failedRun.id,
  });
}
