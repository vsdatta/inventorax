import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const COMPARISON_CLASSIFICATIONS = [
  "EXACT_DUPLICATE",
  "NEAR_DUPLICATE",
  "VARIATION",
  "IMPROVEMENT",
  "SUBCOMPONENT",
  "PARENT_CHILD",
  "DISTINCT",
  "INSUFFICIENT_EVIDENCE",
] as const;

// Pairwise invention comparison beyond title similarity — mechanism,
// architecture, workflow, data flow, control logic, implementation,
// technical effect. Never auto-merges; always leaves a recommendedAction
// for the founder.
export const inventionComparisonsTable = pgTable("invention_comparisons", {
  id: text("id").primaryKey(),
  inventionAId: text("invention_a_id").notNull(),
  inventionBId: text("invention_b_id").notNull(),
  classification: text("classification").notNull(),
  similarities: jsonb("similarities").notNull(), // string[]
  differences: jsonb("differences").notNull(), // string[]
  evidenceIds: text("evidence_ids").array(),
  confidence: text("confidence").notNull().default("low"), // low|medium|high
  recommendedAction: text("recommended_action").notNull(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertInventionComparisonSchema = createInsertSchema(
  inventionComparisonsTable,
).omit({ id: true, createdAt: true });
export type InsertInventionComparison = z.infer<typeof insertInventionComparisonSchema>;
export type InventionComparison = typeof inventionComparisonsTable.$inferSelect;
