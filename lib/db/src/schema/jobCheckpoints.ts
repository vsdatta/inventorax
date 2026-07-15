import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { jobRunsTable } from "./jobRuns";
import { projectsTable } from "./projects";

/**
 * Generic granular checkpoint ledger for phases 4+ (MECHANISM_EXTRACTION,
 * INVENTION_COMPARISON, REPORT_GENERATION, CLEANUP/post-audit cascade).
 * Phase 3 (HIGH_PRIORITY_EXTRACTION) keeps its own dedicated
 * `project_batches` table unchanged — see docs/GRANULAR_CHECKPOINT_AUDIT.md
 * §2 for why this is a new table rather than a generalization of it.
 *
 * Idempotency key: (jobRunId, phase, unitType, unitKey, analysisVersion).
 * `jobRunId` is nullable only for REPORT_GENERATION checkpoints, which are
 * not tied to any pipeline run (on-demand exports) — see audit doc §2.2.
 *
 * Resume/retry carry SUCCEEDED rows forward into the new job run's id by
 * re-inserting them (never mutating the original row's jobRunId), matching
 * the existing carry-forward-by-reinsertion convention used for incremental
 * code-symbol extraction elsewhere in this codebase.
 */
export const jobCheckpointsTable = pgTable("job_checkpoints", {
  id: text("id").primaryKey(),
  jobRunId: text("job_run_id").references(() => jobRunsTable.id, { onDelete: "cascade" }),
  // Nullable: REPORT_GENERATION checkpoints for a portfolio-wide/global
  // report (no single owning project) use null here — see audit doc §2.2.
  projectId: text("project_id").references(() => projectsTable.id, { onDelete: "cascade" }),
  phase: text("phase").notNull(),
  // architecture_summary | symbol_extraction | component_mapping |
  // candidate_extraction | candidate_persist | report | cascade_step
  unitType: text("unit_type").notNull(),
  // A stable id for the unit when one exists (e.g. the created candidate
  // id, the cascade step's own identifier). Not part of the idempotency
  // key — unitKey is, since unitId may not be known until after success.
  unitId: text("unit_id"),
  // The stable identity used for idempotency/dedup — a singleton token
  // ("main") for whole-phase AI-call units, a content-derived key for
  // per-candidate/report units.
  unitKey: text("unit_key").notNull(),
  status: text("status").notNull().default("PENDING"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  attempt: integer("attempt").notNull().default(1),
  inputHash: text("input_hash"),
  outputHash: text("output_hash"),
  // A durable pointer to the unit's result (object storage path, created
  // row id) — cheap to store, doesn't require re-reading `payload`.
  outputReference: text("output_reference"),
  // The actual cached output data (raw AI response, symbol/candidate
  // list) needed to skip real work on carry-forward — see audit doc §2.3.
  payload: jsonb("payload"),
  errorMessage: text("error_message"),
  retryable: integer("retryable").notNull().default(1), // 1=true, 0=false (kept as int for simple SQL filters)
  // True when this row was copied from a prior run via
  // carryForwardSucceededCheckpoints (resume/retry). Lets
  // computeCheckpointProgress count reused vs. freshly-executed units
  // without a join. Always false for rows created fresh in this run.
  carriedForward: boolean("carried_forward").notNull().default(false),
  // The project version / content-hash scope this checkpoint is valid
  // for — an incompatible analysisVersion on retry means "Full Rebuild",
  // never a silent stale-checkpoint reuse.
  analysisVersion: text("analysis_version").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const JOB_CHECKPOINT_STATUSES = [
  "PENDING",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "SKIPPED",
  "INVALIDATED",
] as const;
export type JobCheckpointStatus = (typeof JOB_CHECKPOINT_STATUSES)[number];

export const insertJobCheckpointSchema = createInsertSchema(jobCheckpointsTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertJobCheckpoint = z.infer<typeof insertJobCheckpointSchema>;
export type JobCheckpoint = typeof jobCheckpointsTable.$inferSelect;
