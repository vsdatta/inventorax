import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const CONFLICT_TYPES = [
  "invention_count_mismatch",
  "invention_title_mismatch",
  "implementation_status_mismatch",
  "date_mismatch",
  "duplicate_invention_id",
  "patent_status_mismatch",
  "project_name_mismatch",
  "book_registry_mismatch",
  "other",
] as const;

export const CONFLICT_SEVERITIES = ["low", "medium", "high", "critical"] as const;

export const CONFLICT_STATUSES = [
  "OPEN",
  "UNDER_REVIEW",
  "RESOLVED",
  "ACCEPTED_VARIATION",
  "SOURCE_ERROR",
  "CANONICAL_OVERRIDE",
] as const;

// Never silently pick one source when two sources disagree — a conflict row
// must exist, quoting both sides verbatim, until a founder resolves it.
export const sourceConflictsTable = pgTable("source_conflicts", {
  id: text("id").primaryKey(),
  conflictType: text("conflict_type").notNull(),
  relatedEntityType: text("related_entity_type"),
  relatedEntityId: text("related_entity_id"),
  sourceAId: text("source_a_id").notNull(),
  sourceAExcerpt: text("source_a_excerpt").notNull(),
  sourceBId: text("source_b_id").notNull(),
  sourceBExcerpt: text("source_b_excerpt").notNull(),
  description: text("description").notNull(),
  severity: text("severity").notNull().default("medium"),
  status: text("status").notNull().default("OPEN"),
  recommendedResolution: text("recommended_resolution"),
  resolvedBy: text("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolutionNotes: text("resolution_notes"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertSourceConflictSchema = createInsertSchema(
  sourceConflictsTable,
).omit({ id: true, createdAt: true });
export type InsertSourceConflict = z.infer<typeof insertSourceConflictSchema>;
export type SourceConflict = typeof sourceConflictsTable.$inferSelect;
