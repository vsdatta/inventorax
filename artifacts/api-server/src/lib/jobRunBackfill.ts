import { db, projectsTable, jobRunsTable } from "@workspace/db";
import { newId } from "./ids";

/**
 * Idempotently creates a job_run row for every historical `projects` row
 * that predates this feature and has none yet. Never guesses a real user
 * id — every backfilled row gets `initiatedBy: "SYSTEM"` and
 * `backfilled: true`, so it stays permanently distinguishable from a
 * genuinely-captured initiator. Historical timestamps are preserved
 * (initiatedAt/createdAt mirror the project's own createdAt, and terminal
 * timestamps mirror updatedAt) rather than defaulting to "now", so a
 * backfilled row never looks like it just ran.
 *
 * Safe to run repeatedly: it only ever inserts a row for a project id
 * that has zero existing job_run rows, so re-running after new live jobs
 * have started never creates a duplicate or clobbers a real run.
 */
export async function backfillJobRuns(): Promise<{ created: number; skipped: number }> {
  const allProjects = await db.select().from(projectsTable);
  const existingProjectIds = new Set(
    (await db.select({ projectId: jobRunsTable.projectId }).from(jobRunsTable)).map((r) => r.projectId),
  );

  const toBackfill = allProjects.filter((p) => !existingProjectIds.has(p.id));
  if (toBackfill.length === 0) {
    return { created: 0, skipped: allProjects.length };
  }

  const statusMap: Record<string, string> = {
    completed: "COMPLETED",
    completed_with_warnings: "COMPLETED_WITH_WARNINGS",
    failed: "FAILED",
    running: "RUNNING",
    queued: "QUEUED",
    partially_analyzed: "COMPLETED_WITH_WARNINGS",
  };

  const rows = toBackfill.map((project) => {
    const status = statusMap[project.status] ?? "COMPLETED";
    const isTerminal = status !== "RUNNING" && status !== "QUEUED";
    return {
      id: newId("jobrun"),
      projectId: project.id,
      sourceId: project.sourceId,
      initiatedBy: "SYSTEM",
      initiatedAt: project.createdAt,
      analysisMode: project.analysisMode ?? "full_rebuild",
      status,
      currentPhase: project.currentPhase,
      lastCompletedPhase: project.currentPhase,
      progressPercent: isTerminal ? 100 : 0,
      startedAt: project.createdAt,
      completedAt: status === "COMPLETED" || status === "COMPLETED_WITH_WARNINGS" ? project.updatedAt : null,
      failedAt: status === "FAILED" ? project.updatedAt : null,
      errorMessage: project.error ?? null,
      warningCount: project.warningCount ?? 0,
      filesProcessed: project.fileCount ?? null,
      filesSkipped: project.failureCount ?? null,
      evidenceCreated: project.evidenceCount ?? 0,
      candidatesCreated: project.candidateCount ?? 0,
      reportObjectPath: project.reportObjectPath ?? null,
      backfilled: true,
    };
  });

  await db.insert(jobRunsTable).values(rows);
  return { created: rows.length, skipped: allProjects.length - rows.length };
}
