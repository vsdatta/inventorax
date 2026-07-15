import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import {
  db,
  jobRunsTable,
  projectsTable,
  contributionRevisionsTable,
  publicationRevisionsTable,
  auditEventsTable,
  type JobRun,
  type Role,
} from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";
import { loadRole } from "../middlewares/requireRole";
import { runProjectAudit } from "../lib/projectAudit";
import {
  requestPause,
  requestCancel,
  cancelNonRunningJobRun,
  createResumeJobRun,
  createRetryJobRun,
  isStageRetryCompatible,
  checkFullRebuildRequired,
} from "../lib/jobRunControl";
import { recordAuditEvent } from "../lib/audit";
import { backfillJobRuns } from "../lib/jobRunBackfill";
import { requireRole } from "../middlewares/requireRole";
import { listCheckpointsForJobRun, computeCheckpointProgress } from "../lib/jobCheckpoints";
import { jobCheckpointsTable } from "@workspace/db";

const router: IRouter = Router();

/**
 * Authorization matrix for job-run control actions (spec §12):
 *  - FOUNDER: every action, on every job.
 *  - ADMIN: every operational action (pause/resume/retry/cancel), on every
 *    job — day-to-day operations, not gated by who started the run.
 *  - CONTRIBUTOR / VIEWER: may only ever act on a job they personally
 *    initiated (`initiatedBy === req.userId`); acting on someone else's
 *    job is a 403, not a filtered-out 404, so the denial is legible.
 *  - Reviewer roles (RESEARCH_REVIEWER/PATENT_REVIEWER/ACADEMIC_REVIEWER):
 *    read-only everywhere — they can view jobs but never call a control
 *    action, matching every other reviewer route in this codebase (they
 *    approve/reject revisions, they don't operate the pipeline).
 */
const OPERATIONAL_ROLES: Role[] = ["FOUNDER", "ADMIN"];

function canControl(role: Role, job: JobRun, userId: string): boolean {
  if (OPERATIONAL_ROLES.includes(role)) return true;
  return job.initiatedBy === userId;
}

async function loadJobRunOr404(req: Request, res: Response): Promise<JobRun | undefined> {
  const [row] = await db.select().from(jobRunsTable).where(eq(jobRunsTable.id, String(req.params.id)));
  if (!row) {
    res.status(404).json({ error: "Job run not found" });
    return undefined;
  }
  return row;
}

/**
 * GET /job-runs — "My Jobs" (default) or "Workspace Jobs" (`?scope=all`,
 * FOUNDER/ADMIN only). Reviewers additionally see jobs for projects that
 * produced a FOUNDER_REVIEW_REQUIRED revision in their own domain
 * (RESEARCH_REVIEWER -> research contributions, PATENT_REVIEWER /
 * ACADEMIC_REVIEWER -> publication candidates) even if they didn't start
 * those jobs — this is the "review-required jobs in their domain" clause
 * of the authorization matrix; everything else about scoping stays
 * initiator-based.
 */
router.get("/job-runs", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.userId as string;
  const role = await loadRole(userId);
  const scope = String(req.query.scope ?? "mine");
  const projectIdFilter = req.query.projectId ? String(req.query.projectId) : undefined;

  if (scope === "all" && !OPERATIONAL_ROLES.includes(role)) {
    res.status(403).json({ error: "Only FOUNDER or ADMIN may view all workspace jobs" });
    return;
  }

  let rows: JobRun[];
  if (scope === "all") {
    rows = await db
      .select()
      .from(jobRunsTable)
      .where(projectIdFilter ? eq(jobRunsTable.projectId, projectIdFilter) : undefined)
      .orderBy(desc(jobRunsTable.createdAt));
  } else {
    const ownJobsCondition = eq(jobRunsTable.initiatedBy, userId);
    let reviewerProjectIds: string[] = [];
    if (role === "RESEARCH_REVIEWER" || role === "PATENT_REVIEWER" || role === "ACADEMIC_REVIEWER") {
      const table = role === "RESEARCH_REVIEWER" ? contributionRevisionsTable : publicationRevisionsTable;
      const pending = await db
        .select({ sourceAnalysisVersion: table.sourceAnalysisVersion })
        .from(table)
        .where(eq(table.status, "FOUNDER_REVIEW_REQUIRED"));
      reviewerProjectIds = pending
        .map((p) => p.sourceAnalysisVersion)
        .filter((id): id is string => !!id);
    }
    const scopeCondition =
      reviewerProjectIds.length > 0
        ? or(ownJobsCondition, inArray(jobRunsTable.projectId, reviewerProjectIds))
        : ownJobsCondition;
    rows = await db
      .select()
      .from(jobRunsTable)
      .where(projectIdFilter ? and(scopeCondition, eq(jobRunsTable.projectId, projectIdFilter)) : scopeCondition)
      .orderBy(desc(jobRunsTable.createdAt));
  }
  res.json(rows);
});

// Read access is intentionally wider than control access — a reviewer or a
// contributor can look up a specific job by id (e.g. from a shared link or
// a notification) even if they can't pause/resume/retry/cancel it; only the
// action routes below enforce the tighter ownership/role check.
router.get("/job-runs/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  // Attach checkpoint progress summary when checkpoint rows exist for this
  // run — powers the segmented progress bar and completion summary in the
  // Jobs UI without a separate API call. Null for runs with no checkpoints
  // (pre-checkpointing runs, or runs whose checkpoints were cleaned up).
  let checkpointSummary = null;
  try {
    const progress = await computeCheckpointProgress(row.id);
    if (progress.unitsTotal > 0) checkpointSummary = progress;
  } catch {
    // Non-fatal: if the checkpoint summary fails, still return the job row.
  }
  res.json({ ...row, checkpointSummary });
});

/** Full, append-only audit trail for one job run (its own lifecycle events
 * plus the project-level events recorded under the same entityId chain). */
router.get("/job-runs/:id/audit-trail", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const [jobRunEvents, projectEvents] = await Promise.all([
    db.select().from(auditEventsTable).where(eq(auditEventsTable.entityId, row.id)),
    db.select().from(auditEventsTable).where(eq(auditEventsTable.entityId, row.projectId)),
  ]);
  const all = [...jobRunEvents, ...projectEvents].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  res.json(all);
});

router.post("/job-runs/:id/pause", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const role = await loadRole(req.userId as string);
  if (!canControl(role, row, req.userId as string)) {
    res.status(403).json({ error: "You may only pause jobs you initiated" });
    return;
  }
  if (row.status !== "RUNNING" && row.status !== "QUEUED") {
    res.status(409).json({ error: `Cannot pause a job in status ${row.status}` });
    return;
  }
  const updated = await requestPause(row.id);
  res.json({ ...updated, message: "Pause requested — will take effect at the next phase boundary." });
});

router.post("/job-runs/:id/cancel", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const role = await loadRole(req.userId as string);
  if (!canControl(role, row, req.userId as string)) {
    res.status(403).json({ error: "You may only cancel jobs you initiated" });
    return;
  }
  if (row.status === "COMPLETED" || row.status === "COMPLETED_WITH_WARNINGS" || row.status === "FAILED" || row.status === "CANCELLED") {
    res.status(409).json({ error: `Cannot cancel a job already in terminal status ${row.status}` });
    return;
  }
  if (row.status === "QUEUED" || row.status === "PAUSED") {
    const updated = await cancelNonRunningJobRun(row);
    res.json(updated);
    return;
  }
  const updated = await requestCancel(row.id);
  res.json({ ...updated, message: "Cancel requested — will take effect at the next phase boundary." });
});

router.post("/job-runs/:id/resume", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const role = await loadRole(req.userId as string);
  if (!canControl(role, row, req.userId as string)) {
    res.status(403).json({ error: "You may only resume jobs you initiated" });
    return;
  }
  if (row.status !== "PAUSED") {
    res.status(409).json({ error: `Cannot resume a job in status ${row.status}` });
    return;
  }
  const { jobRun: newRun, metrics } = await createResumeJobRun(row);
  await recordAuditEvent({
    actorUserId: req.userId,
    action: "job_run.resumed",
    entityType: "job_run",
    entityId: newRun.id,
    metadata: { resumedFromJobRunId: row.id, projectId: row.projectId, ...metrics },
  });
  void runProjectAudit(row.projectId).catch((err) => {
    req.log.error({ err }, "resumed project audit crashed");
  });
  res.status(201).json({ ...newRun, checkpointMetrics: metrics });
});

/**
 * Retry Failed Stage — only offered when the failed run got at least
 * through the expensive HIGH_PRIORITY_EXTRACTION phase (or never needed
 * it, for re_evaluate). Otherwise responds 409 with a structured
 * recommendation to run a Full Rebuild instead of silently doing one
 * under the "retry" label.
 */
router.post("/job-runs/:id/retry", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const role = await loadRole(req.userId as string);
  if (!canControl(role, row, req.userId as string)) {
    res.status(403).json({ error: "You may only retry jobs you initiated" });
    return;
  }
  if (row.status !== "FAILED") {
    res.status(409).json({ error: `Cannot retry a job in status ${row.status}, only FAILED jobs are retryable` });
    return;
  }
  if (!isStageRetryCompatible(row)) {
    res.status(409).json({
      error: "This run failed before reaching a checkpointed phase, so retrying the failed stage would redo nearly the whole run.",
      recommendation: "full_rebuild",
      lastCompletedPhase: row.lastCompletedPhase,
    });
    return;
  }
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, row.projectId));
  if (project?.rawDeletedAt && row.analysisMode !== "re_evaluate") {
    res.status(409).json({
      error: "The raw archive for this source was deleted under ephemeral retention; re-upload it before retrying, or use Re-Evaluate.",
      recommendation: "reupload_or_reevaluate",
    });
    return;
  }
  const rebuildCheck = await checkFullRebuildRequired({
    run: row,
    rawDeletedAt: project?.rawDeletedAt ?? null,
    analysisMode: row.analysisMode,
  });
  if (rebuildCheck.recommend) {
    res.status(409).json({
      error: "This run's checkpoint state is not safely resumable.",
      recommendation: "full_rebuild",
      reasons: rebuildCheck.reasons,
    });
    return;
  }
  const { jobRun: newRun, metrics } = await createRetryJobRun(row);
  await recordAuditEvent({
    actorUserId: req.userId,
    action: "job_run.retried",
    entityType: "job_run",
    entityId: newRun.id,
    metadata: { retryOfJobRunId: row.id, projectId: row.projectId, ...metrics },
  });
  await db
    .update(projectsTable)
    .set({ status: "running" })
    .where(eq(projectsTable.id, row.projectId));
  void runProjectAudit(row.projectId).catch((err) => {
    req.log.error({ err }, "retried project audit crashed");
  });
  res.status(201).json({ ...newRun, checkpointMetrics: metrics });
});

/**
 * View Checkpoints: the full granular checkpoint ledger for a job run —
 * powers the Jobs UI dialog showing per-unit status/attempt/reused state.
 */
router.get("/job-runs/:id/checkpoints", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const checkpoints = await listCheckpointsForJobRun(row.id);
  res.json(checkpoints);
});

/**
 * Retry Failed Units: re-runs ONLY the checkpointed units still in FAILED
 * status for this job run, in place (bumping their `attempt`), instead of
 * creating a whole new job run. Requires the run itself to be in a
 * resumable/failed state — this is a narrower action than "Retry" (which
 * creates a brand-new job_run row) and is meant for the common case of "one
 * candidate failed to persist, everything else is fine".
 */
router.post("/job-runs/:id/retry-failed-units", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const role = await loadRole(req.userId as string);
  if (!canControl(role, row, req.userId as string)) {
    res.status(403).json({ error: "You may only retry units on jobs you initiated" });
    return;
  }
  const checkpoints = await listCheckpointsForJobRun(row.id);
  const failed = checkpoints.filter((c) => c.status === "FAILED");
  if (failed.length === 0) {
    res.status(409).json({ error: "This job run has no FAILED checkpoint units to retry." });
    return;
  }
  // Marking them PENDING (not deleting) lets the next pipeline pass over
  // this exact job_run pick them back up via the normal
  // findCheckpoint/isCheckpointReusable path — a FAILED->PENDING row is
  // simply "not yet SUCCEEDED", which is exactly what triggers real work.
  await db
    .update(jobCheckpointsTable)
    .set({ status: "PENDING", errorMessage: null })
    .where(and(eq(jobCheckpointsTable.jobRunId, row.id), eq(jobCheckpointsTable.status, "FAILED")));
  await recordAuditEvent({
    actorUserId: req.userId,
    action: "job_run.retry_failed_units",
    entityType: "job_run",
    entityId: row.id,
    metadata: { projectId: row.projectId, unitsQueued: failed.length, unitTypes: failed.map((f) => f.unitType) },
  });
  await db.update(projectsTable).set({ status: "running" }).where(eq(projectsTable.id, row.projectId));
  void runProjectAudit(row.projectId).catch((err) => {
    req.log.error({ err }, "retry-failed-units project audit crashed");
  });
  res.status(202).json({ message: `Re-queued ${failed.length} failed unit(s).`, unitsQueued: failed.length });
});

/** Export Job Diagnostic: a single downloadable JSON blob with the job
 * run row, its full checkpoint ledger, and its audit trail — for sharing
 * with support/engineering without shell/DB access. */
router.get("/job-runs/:id/diagnostic", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const row = await loadJobRunOr404(req, res);
  if (!row) return;
  const [checkpoints, jobRunEvents, projectEvents, rebuildCheck] = await Promise.all([
    listCheckpointsForJobRun(row.id),
    db.select().from(auditEventsTable).where(eq(auditEventsTable.entityId, row.id)),
    db.select().from(auditEventsTable).where(eq(auditEventsTable.entityId, row.projectId)),
    checkFullRebuildRequired({ run: row, analysisMode: row.analysisMode }),
  ]);
  const auditTrail = [...jobRunEvents, ...projectEvents].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  res.setHeader("Content-Disposition", `attachment; filename="job-run-${row.id}-diagnostic.json"`);
  res.json({
    exportedAt: new Date().toISOString(),
    jobRun: row,
    checkpoints,
    auditTrail,
    fullRebuildRecommendation: rebuildCheck,
  });
});

/**
 * FOUNDER-only: run the historical-projects job_run backfill on demand
 * (idempotent — see backfillJobRuns() doc comment). Exists so this can be
 * triggered from the workspace without shell access after initial launch,
 * in addition to the one-time `scripts/backfillJobRuns.ts` run performed
 * as part of shipping this feature.
 */
router.post(
  "/job-runs/backfill",
  requireAuth,
  requireRole(["FOUNDER"]),
  async (_req: Request, res: Response): Promise<void> => {
    const result = await backfillJobRuns();
    res.json(result);
  },
);

export default router;
