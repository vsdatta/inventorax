import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { projectsTable } from "./projects";

/**
 * Canonical ownership + lifecycle ledger for every analysis execution
 * attempt. Layered ON TOP of `projects` (which remains the authoritative
 * results/status record for backward compatibility — nothing here replaces
 * `projects.status`/`currentPhase`, both are kept in lockstep). Unlike
 * `projects` (one immutable row per analysis *version*), `job_runs` is
 * one row per *attempt*: a project version can accumulate several job_run
 * rows over its life (original run, a paused/resumed continuation, a
 * retried failed stage), each individually attributable to whoever
 * started/controlled it. Never delete or mutate a terminal (COMPLETED,
 * COMPLETED_WITH_WARNINGS, FAILED, CANCELLED) row except for the fields explicitly reserved above —
 * this is an audit-grade ledger, not a mutable job-queue row.
 */
export const jobRunsTable = pgTable("job_runs", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projectsTable.id, { onDelete: "cascade" }),
  sourceId: text("source_id").notNull(),
  // The Clerk user id that started this run, or the literal string "SYSTEM"
  // for system-triggered work, or "UNKNOWN" for a backfilled historical run
  // with no recoverable actor evidence. Never invent a real user id here.
  initiatedBy: text("initiated_by").notNull(),
  initiatedAt: timestamp("initiated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  // full_rebuild|changes_only|re_evaluate — mirrors projects.analysisMode.
  analysisMode: text("analysis_mode").notNull(),
  // QUEUED|RUNNING|PAUSED|COMPLETED|COMPLETED_WITH_WARNINGS|FAILED|CANCELLED
  status: text("status").notNull().default("QUEUED"),
  currentPhase: text("current_phase"),
  lastCompletedPhase: text("last_completed_phase"),
  progressPercent: integer("progress_percent").notNull().default(0),
  // Small pointer/snapshot needed to safely continue this exact run (which
  // phase to resume into, counts at pause time) — NOT a duplicate of the
  // large `retainedIntelligence` blob already persisted on `projects`.
  checkpointData: jsonb("checkpoint_data"),
  // Cooperative control flags: set true by the pause/cancel API handler,
  // read and cleared by the pipeline's own phase-boundary checks. Pausing
  // or cancelling never interrupts an in-flight atomic operation — only
  // the next phase boundary honors the request. See lib/jobRunControl.ts.
  pauseRequested: boolean("pause_requested").notNull().default(false),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  // Lineage: set on a new job_run row created by "Retry Failed Stage"
  // (points at the preserved, immutable FAILED row) or by "Resume" (points
  // at the preserved, immutable PAUSED row). A run created by Full Rebuild
  // (a brand-new project version) sets neither.
  retryOfJobRunId: text("retry_of_job_run_id"),
  resumedFromJobRunId: text("resumed_from_job_run_id"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  errorMessage: text("error_message"),
  warningCount: integer("warning_count").notNull().default(0),
  filesProcessed: integer("files_processed"),
  filesSkipped: integer("files_skipped"),
  evidenceCreated: integer("evidence_created").notNull().default(0),
  candidatesCreated: integer("candidates_created").notNull().default(0),
  revisionsCreated: integer("revisions_created").notNull().default(0),
  reportObjectPath: text("report_object_path"),
  // The audit_events row for this run's terminal transition (completed/
  // failed/paused/cancelled) — same pattern as notifications.auditEventId.
  auditEventId: text("audit_event_id"),
  // True only for rows created by the historical-projects backfill, so an
  // uncertain/reconstructed row is always distinguishable from a real
  // live-captured one (see docs/JOB_RUN_OWNERSHIP_AND_RESUME_REPORT.md).
  backfilled: boolean("backfilled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const JOB_RUN_STATUSES = [
  "QUEUED",
  "RUNNING",
  "PAUSED",
  "COMPLETED",
  "COMPLETED_WITH_WARNINGS",
  "FAILED",
  "CANCELLED",
] as const;
export type JobRunStatus = (typeof JOB_RUN_STATUSES)[number];

export const insertJobRunSchema = createInsertSchema(jobRunsTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertJobRun = z.infer<typeof insertJobRunSchema>;
export type JobRun = typeof jobRunsTable.$inferSelect;
