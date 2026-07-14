import { bigint, boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sourcesTable } from "./sources";

// A forensic audit subject — typically an uploaded ZIP of an existing
// Replit project / codebase. Static analysis only; nothing here executes
// uploaded code.
export const projectsTable = pgTable("projects", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => sourcesTable.id),
  name: text("name").notNull(),
  // queued|running|completed|completed_with_warnings|partially_analyzed|failed
  status: text("status").notNull().default("queued"),
  // Fine-grained pipeline phase for progress display and resume, e.g.
  // ARCHIVE_INVENTORY|FILE_CLASSIFICATION|HIGH_PRIORITY_EXTRACTION|
  // MECHANISM_EXTRACTION|INVENTION_COMPARISON|REPORT_GENERATION|CLEANUP|COMPLETE
  currentPhase: text("current_phase"),
  totalBatches: integer("total_batches"),
  completedBatches: integer("completed_batches").notNull().default(0),
  warningCount: integer("warning_count").notNull().default(0),
  failureCount: integer("failure_count").notNull().default(0),
  evidenceCount: integer("evidence_count").notNull().default(0),
  candidateCount: integer("candidate_count").notNull().default(0),
  fileCount: integer("file_count"),
  totalSizeBytes: bigint("total_size_bytes", { mode: "number" }),
  architectureSummary: jsonb("architecture_summary"), // { stack, layers, notes }
  dbApiMap: jsonb("db_api_map"), // { tables, endpoints }
  securityFindings: jsonb("security_findings"), // [{ severity, file, description }]
  duplicateMatches: jsonb("duplicate_matches"), // [{ inventionId, similarity, reason }]
  missingEvidence: jsonb("missing_evidence"), // [string]
  reportObjectPath: text("report_object_path"),
  error: text("error"),
  // A specific, non-generic reason a run was rejected outright (e.g.
  // "ZIP64 not supported", "exceeds expanded-size limit") as opposed to a
  // generic error message. Never set to a vague "too many files" reason.
  rejectionReason: text("rejection_reason"),
  // Version lineage for Re-Audit/Re-Evaluate: each run is an immutable row.
  // rootProjectId points at the first version (self-referencing chain);
  // null on the root row itself.
  rootProjectId: text("root_project_id"),
  versionNumber: integer("version_number").notNull().default(1),
  previousVersionId: text("previous_version_id"),
  // full_rebuild|changes_only|re_evaluate
  analysisMode: text("analysis_mode").notNull().default("full_rebuild"),
  // sha256 of the source as of this analysis run, so later runs can detect
  // whether the underlying source has changed.
  sourceHashAtAnalysis: text("source_hash_at_analysis"),
  // ephemeral|retained — mirrors the source's retention mode at analysis
  // time so a project can outlive a since-deleted raw archive.
  retentionMode: text("retention_mode").notNull().default("ephemeral"),
  rawDeletedAt: timestamp("raw_deleted_at", { withTimezone: true }),
  rawDeletionReceipt: jsonb("raw_deletion_receipt"),
  // Structured findings retained independently of the raw archive so
  // Re-Evaluate can run after the raw bytes are gone: inventory summary,
  // text-sample excerpts with citations, db/api signals, batch findings.
  retainedIntelligence: jsonb("retained_intelligence"),
  // When false (default), entries matching the default ingestion
  // exclude-list (node_modules, vendor, build output, coverage, caches,
  // .git, lockfiles) are dropped before inventory/analysis and never
  // counted toward fileCount. Set true to opt this specific audit run out
  // of the default exclusions (e.g. deliberately auditing a vendored dep).
  includeExcludedPaths: boolean("include_excluded_paths").notNull().default(false),
  // Tally of files dropped by the default exclude-list on this run, so the
  // omission is visible rather than silent: [{ id, label, count }].
  excludedFileSummary: jsonb("excluded_file_summary"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertProjectSchema = createInsertSchema(projectsTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projectsTable.$inferSelect;
