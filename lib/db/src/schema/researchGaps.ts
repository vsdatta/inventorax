import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Coarse gap category — required so the system never conflates "we haven't
// searched the literature" with "our own corpus is missing something".
export const GAP_CATEGORIES = [
  "INTERNAL_CORPUS_GAP",
  "EXTERNAL_LITERATURE_GAP",
  "IMPLEMENTATION_GAP",
  "EVIDENCE_GAP",
  "VALIDATION_GAP",
] as const;

// Finer-grained gap type used for the explanation/UI label.
export const GAP_TYPES = [
  "missing_evidence",
  "missing_implementation",
  "missing_validation",
  "missing_chronology",
  "missing_research_question",
  "missing_methodology",
  "missing_comparison",
  "missing_limitation_analysis",
  "missing_publication",
  "missing_patent_mapping",
  "inconsistent_naming",
  "incomplete_invention_record",
  "unresolved_duplicate",
  "unsupported_claim",
] as const;

export const researchGapsTable = pgTable("research_gaps", {
  id: text("id").primaryKey(),
  gapCategory: text("gap_category").notNull(),
  gapType: text("gap_type").notNull(),
  relatedEntityType: text("related_entity_type"),
  relatedEntityId: text("related_entity_id"),
  severity: text("severity").notNull().default("medium"), // low|medium|high
  explanation: text("explanation").notNull(),
  evidenceIds: text("evidence_ids").array(),
  recommendedAction: text("recommended_action"),
  assignee: text("assignee"),
  status: text("status").notNull().default("open"), // open|in_progress|resolved|wont_fix
  dueDate: timestamp("due_date", { withTimezone: true }),
  founderReviewState: text("founder_review_state").notNull().default("pending"), // pending|reviewed
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertResearchGapSchema = createInsertSchema(
  researchGapsTable,
).omit({ id: true, createdAt: true });
export type InsertResearchGap = z.infer<typeof insertResearchGapSchema>;
export type ResearchGap = typeof researchGapsTable.$inferSelect;
