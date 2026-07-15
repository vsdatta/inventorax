import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, jobCheckpointsTable, type JobCheckpoint, type JobCheckpointStatus } from "@workspace/db";
import { newId } from "./ids";
import { logger } from "./logger";

/** Deterministic content hash used as `inputHash`/`outputHash` — stable
 * across process restarts/resumes, unlike object identity or JSON key order
 * (we sort keys via a stable stringify). */
export function hashContent(value: unknown): string {
  const stable = stableStringify(value);
  return createHash("sha256").update(stable).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

export interface CheckpointIdentity {
  jobRunId: string | null;
  /** Null for portfolio-wide/global report checkpoints with no single
   * owning project — see docs/GRANULAR_CHECKPOINT_AUDIT.md §2.2. */
  projectId: string | null;
  phase: string;
  unitType: string;
  unitKey: string;
  analysisVersion: string;
}

/** Looks up an existing checkpoint for this exact identity, if any — used
 * both to decide "skip, already succeeded" and to find a FAILED row to
 * retry in place (bumping `attempt`) rather than accumulating duplicate
 * rows for the same logical unit within one job run. */
export async function findCheckpoint(identity: CheckpointIdentity): Promise<JobCheckpoint | undefined> {
  const conditions = [
    identity.projectId ? eq(jobCheckpointsTable.projectId, identity.projectId) : isNull(jobCheckpointsTable.projectId),
    eq(jobCheckpointsTable.phase, identity.phase),
    eq(jobCheckpointsTable.unitType, identity.unitType),
    eq(jobCheckpointsTable.unitKey, identity.unitKey),
    eq(jobCheckpointsTable.analysisVersion, identity.analysisVersion),
  ];
  if (identity.jobRunId) {
    conditions.push(eq(jobCheckpointsTable.jobRunId, identity.jobRunId));
  }
  const [row] = await db
    .select()
    .from(jobCheckpointsTable)
    .where(and(...conditions));
  return row;
}

/**
 * Runs `work()` under a checkpoint. If a SUCCEEDED checkpoint with a
 * matching `inputHash` already exists (carried forward from a resume/retry,
 * or from an earlier attempt within the same run), `work()` is never
 * called — the cached `payload`/`outputReference` is returned instead. This
 * is the real mechanism behind "AI calls avoided" and "units reused".
 *
 * On failure, `work()`'s error is caught, recorded as a FAILED checkpoint,
 * and re-thrown to `onFailure` (if provided) instead of aborting silently —
 * callers decide whether a failed unit should abort the phase (extraction
 * calls, which everything downstream depends on) or just be skipped and
 * continue (independent per-candidate/report units).
 */
export async function withCheckpoint<T>(
  identity: CheckpointIdentity,
  input: unknown,
  work: () => Promise<{ result: T; outputReference?: string | null }>,
): Promise<{ result: T; reused: boolean; checkpoint: JobCheckpoint }> {
  const inputHash = hashContent(input);
  const existing = await findCheckpoint(identity);

  if (existing && existing.status === "SUCCEEDED" && existing.inputHash === inputHash) {
    return { result: existing.payload as T, reused: true, checkpoint: existing };
  }

  const row = existing
    ? (
        await db
          .update(jobCheckpointsTable)
          .set({ status: "RUNNING", startedAt: new Date(), attempt: existing.attempt + 1, inputHash })
          .where(eq(jobCheckpointsTable.id, existing.id))
          .returning()
      )[0]
    : (
        await db
          .insert(jobCheckpointsTable)
          .values({
            id: newId("ckpt"),
            jobRunId: identity.jobRunId,
            projectId: identity.projectId,
            phase: identity.phase,
            unitType: identity.unitType,
            unitKey: identity.unitKey,
            analysisVersion: identity.analysisVersion,
            status: "RUNNING",
            startedAt: new Date(),
            inputHash,
          })
          .returning()
      )[0];

  try {
    const { result, outputReference } = await work();
    const [succeeded] = await db
      .update(jobCheckpointsTable)
      .set({
        status: "SUCCEEDED",
        completedAt: new Date(),
        failedAt: null,
        errorMessage: null,
        outputHash: hashContent(result),
        outputReference: outputReference ?? null,
        payload: result as object,
      })
      .where(eq(jobCheckpointsTable.id, row.id))
      .returning();
    return { result, reused: false, checkpoint: succeeded };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db
      .update(jobCheckpointsTable)
      .set({ status: "FAILED", failedAt: new Date(), errorMessage: message })
      .where(eq(jobCheckpointsTable.id, row.id));
    logger.warn({ identity, err: message }, "job checkpoint unit failed");
    throw error;
  }
}

/** Marks a checkpoint SUCCEEDED without running `work()` again — used by
 * per-item loops (candidates, cascade steps) where the caller already has
 * the result and just needs to record it (see projectAudit.ts). */
export async function recordCheckpointResult(
  identity: CheckpointIdentity,
  input: unknown,
  result: unknown,
  outputReference?: string | null,
): Promise<JobCheckpoint> {
  const inputHash = hashContent(input);
  const existing = await findCheckpoint(identity);
  const values = {
    status: "SUCCEEDED" as JobCheckpointStatus,
    startedAt: existing?.startedAt ?? new Date(),
    completedAt: new Date(),
    failedAt: null,
    errorMessage: null,
    inputHash,
    outputHash: hashContent(result),
    outputReference: outputReference ?? null,
    payload: result as object,
  };
  if (existing) {
    const [row] = await db
      .update(jobCheckpointsTable)
      .set({ ...values, attempt: existing.attempt + 1 })
      .where(eq(jobCheckpointsTable.id, existing.id))
      .returning();
    return row;
  }
  const [row] = await db
    .insert(jobCheckpointsTable)
    .values({
      id: newId("ckpt"),
      jobRunId: identity.jobRunId,
      projectId: identity.projectId,
      phase: identity.phase,
      unitType: identity.unitType,
      unitKey: identity.unitKey,
      analysisVersion: identity.analysisVersion,
      ...values,
    })
    .returning();
  return row;
}

export async function recordCheckpointFailure(
  identity: CheckpointIdentity,
  input: unknown,
  errorMessage: string,
): Promise<JobCheckpoint> {
  const inputHash = hashContent(input);
  const existing = await findCheckpoint(identity);
  if (existing) {
    const [row] = await db
      .update(jobCheckpointsTable)
      .set({ status: "FAILED", failedAt: new Date(), errorMessage, inputHash, attempt: existing.attempt + 1 })
      .where(eq(jobCheckpointsTable.id, existing.id))
      .returning();
    return row;
  }
  const [row] = await db
    .insert(jobCheckpointsTable)
    .values({
      id: newId("ckpt"),
      jobRunId: identity.jobRunId,
      projectId: identity.projectId,
      phase: identity.phase,
      unitType: identity.unitType,
      unitKey: identity.unitKey,
      analysisVersion: identity.analysisVersion,
      status: "FAILED",
      startedAt: new Date(),
      failedAt: new Date(),
      errorMessage,
      inputHash,
    })
    .returning();
  return row;
}

/** True when an existing checkpoint is SUCCEEDED and its stored inputHash
 * still matches the current input — i.e. safe to skip and reuse. */
export function isCheckpointReusable(existing: JobCheckpoint | undefined, input: unknown): existing is JobCheckpoint {
  return !!existing && existing.status === "SUCCEEDED" && existing.inputHash === hashContent(input);
}

/**
 * Resume/retry carry-forward: copies every SUCCEEDED checkpoint from
 * `fromJobRunId` into `toJobRunId` by re-inserting (never mutating the
 * original row — it stays attached to its original, immutable job run).
 * FAILED/PENDING/RUNNING rows are deliberately NOT carried forward: they
 * must be genuinely re-attempted under the new run, which happens
 * naturally because `findCheckpoint` will find nothing for them under
 * `toJobRunId` and treat them as new work.
 *
 * Sets `carriedForward: true` on every copied row so `computeCheckpointProgress`
 * can count reused vs. freshly-executed units without a join.
 */
export async function carryForwardSucceededCheckpoints(
  fromJobRunId: string,
  toJobRunId: string,
): Promise<{ carried: number }> {
  const rows = await db
    .select()
    .from(jobCheckpointsTable)
    .where(and(eq(jobCheckpointsTable.jobRunId, fromJobRunId), eq(jobCheckpointsTable.status, "SUCCEEDED")));
  if (rows.length === 0) return { carried: 0 };
  await db.insert(jobCheckpointsTable).values(
    rows.map((r) => ({
      id: newId("ckpt"),
      jobRunId: toJobRunId,
      projectId: r.projectId,
      phase: r.phase,
      unitType: r.unitType,
      unitId: r.unitId,
      unitKey: r.unitKey,
      status: "SUCCEEDED" as JobCheckpointStatus,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      attempt: r.attempt,
      inputHash: r.inputHash,
      outputHash: r.outputHash,
      outputReference: r.outputReference,
      payload: r.payload,
      analysisVersion: r.analysisVersion,
      carriedForward: true,
    })),
  );
  return { carried: rows.length };
}

/** Unit types that represent a real AI call — used to count aiCallsAvoided
 * (carried-forward AI-call units) vs. aiCallsMade (fresh AI-call units). */
const AI_CALL_UNIT_TYPES = new Set([
  "architecture_summary",
  "symbol_extraction",
  "component_mapping",
  "incremental_code_intelligence",
  "candidate_extraction",
]);

export type CheckpointHealthState =
  | "COMPLETE"
  | "HEALTHY"
  | "PARTIAL_FAILURE"
  | "RETRY_AVAILABLE"
  | "FULL_REBUILD_RECOMMENDED"
  | "INCOMPATIBLE"
  | "EMPTY";

export interface CheckpointProgressModel {
  unitsTotal: number;
  unitsSucceeded: number;
  unitsFailed: number;
  unitsPending: number;
  unitsReused: number;
  unitsRetried: number;
  aiCallsMade: number;
  aiCallsAvoided: number;
  progressPercent: number;
  reusePercent: number;
  retryableFailedUnits: number;
  checkpointHealth: CheckpointHealthState;
}

/**
 * Computes the full checkpoint progress model for a job run from persisted
 * rows — nothing is estimated. Requires the `carriedForward` column
 * (set by carryForwardSucceededCheckpoints) to distinguish reused vs.
 * freshly-executed SUCCEEDED units accurately.
 */
export async function computeCheckpointProgress(jobRunId: string): Promise<CheckpointProgressModel> {
  const rows = await db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.jobRunId, jobRunId));

  if (rows.length === 0) {
    return {
      unitsTotal: 0,
      unitsSucceeded: 0,
      unitsFailed: 0,
      unitsPending: 0,
      unitsReused: 0,
      unitsRetried: 0,
      aiCallsMade: 0,
      aiCallsAvoided: 0,
      progressPercent: 0,
      reusePercent: 0,
      retryableFailedUnits: 0,
      checkpointHealth: "EMPTY",
    };
  }

  const succeeded = rows.filter((r) => r.status === "SUCCEEDED");
  const failed = rows.filter((r) => r.status === "FAILED");
  const pending = rows.filter((r) => r.status === "PENDING" || r.status === "RUNNING");
  const reused = succeeded.filter((r) => r.carriedForward);
  const fresh = succeeded.filter((r) => !r.carriedForward);
  const retried = rows.filter((r) => r.attempt > 1 && r.status === "SUCCEEDED");
  const retryableFailed = failed.filter((r) => r.retryable === 1);

  const aiCallsMade = fresh.filter((r) => AI_CALL_UNIT_TYPES.has(r.unitType)).length;
  const aiCallsAvoided = reused.filter((r) => AI_CALL_UNIT_TYPES.has(r.unitType)).length;

  const progressPercent =
    rows.length > 0 ? Math.round(((succeeded.length + failed.length) / rows.length) * 100) : 0;
  const reusePercent = succeeded.length > 0 ? Math.round((reused.length / succeeded.length) * 100) : 0;

  let checkpointHealth: CheckpointHealthState;
  if (failed.length === 0 && pending.length === 0 && succeeded.length > 0) {
    checkpointHealth = "COMPLETE";
  } else if (failed.length === 0 && pending.length > 0) {
    checkpointHealth = "HEALTHY";
  } else if (failed.length > 0 && retryableFailed.length > 0) {
    checkpointHealth = "RETRY_AVAILABLE";
  } else if (failed.length > 0 && succeeded.length > 0) {
    checkpointHealth = "PARTIAL_FAILURE";
  } else {
    checkpointHealth = "PARTIAL_FAILURE";
  }

  return {
    unitsTotal: rows.length,
    unitsSucceeded: succeeded.length,
    unitsFailed: failed.length,
    unitsPending: pending.length,
    unitsReused: reused.length,
    unitsRetried: retried.length,
    aiCallsMade,
    aiCallsAvoided,
    progressPercent,
    reusePercent,
    retryableFailedUnits: retryableFailed.length,
    checkpointHealth,
  };
}

export interface CheckpointHealthSummary {
  total: number;
  succeeded: number;
  failed: number;
  pending: number;
  running: number;
  skipped: number;
  invalidated: number;
  reused: number;
  aiCallsAvoided: number;
}

/** Summarizes a job run's checkpoints for the Jobs UI / diagnostics export
 * / resume-response metrics. Uses the `carriedForward` flag (set by
 * carryForwardSucceededCheckpoints) to count reused/aiCallsAvoided accurately. */
export async function checkpointHealthSummary(jobRunId: string): Promise<CheckpointHealthSummary> {
  const rows = await db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.jobRunId, jobRunId));
  const count = (status: JobCheckpointStatus) => rows.filter((r) => r.status === status).length;
  const succeeded = rows.filter((r) => r.status === "SUCCEEDED");
  const reused = succeeded.filter((r) => r.carriedForward).length;
  const aiCallsAvoided = succeeded
    .filter((r) => r.carriedForward && AI_CALL_UNIT_TYPES.has(r.unitType))
    .length;
  return {
    total: rows.length,
    succeeded: succeeded.length,
    failed: count("FAILED"),
    pending: count("PENDING"),
    running: count("RUNNING"),
    skipped: count("SKIPPED"),
    invalidated: count("INVALIDATED"),
    reused,
    aiCallsAvoided,
  };
}

export async function listCheckpointsForJobRun(jobRunId: string): Promise<JobCheckpoint[]> {
  return db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.jobRunId, jobRunId));
}
