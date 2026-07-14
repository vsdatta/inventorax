import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const EVIDENCE_STATUSES = [
  "VERIFIED",
  "STRONG",
  "MODERATE",
  "PARTIAL",
  "WEAK",
  "CONFLICTING",
  "MISSING",
  "UNVERIFIED",
] as const;

export const EVIDENCE_DIMENSIONS = [
  "sourceAuthenticity",
  "sourceSpecificity",
  "implementationProof",
  "runtimeProof",
  "dateCertainty",
  "independentCorroboration",
  "consistency",
  "completeness",
  "traceability",
] as const;

// A transparent, explainable quality score attached to any conclusion
// (an invention, a research contribution, a candidate...). Never a black
// box: dimensionScores + explanation must always be returned alongside the
// overall score so the founder can see exactly why a score landed where it
// did.
export const evidenceAssessmentsTable = pgTable("evidence_assessments", {
  id: text("id").primaryKey(),
  entityType: text("entity_type").notNull(), // invention|candidate|research_contribution|...
  entityId: text("entity_id").notNull(),
  status: text("status").notNull().default("UNVERIFIED"),
  dimensionScores: jsonb("dimension_scores").notNull(), // { [dimension]: 0-100 }
  overallScore: integer("overall_score").notNull(),
  confidence: text("confidence").notNull().default("low"), // low|medium|high
  supportingEvidenceIds: text("supporting_evidence_ids").array(),
  opposingEvidenceIds: text("opposing_evidence_ids").array(),
  missingEvidenceNotes: text("missing_evidence_notes"),
  explanation: text("explanation").notNull(),
  reviewStatus: text("review_status").notNull().default("unreviewed"), // unreviewed|confirmed|overridden
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertEvidenceAssessmentSchema = createInsertSchema(
  evidenceAssessmentsTable,
).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertEvidenceAssessment = z.infer<typeof insertEvidenceAssessmentSchema>;
export type EvidenceAssessment = typeof evidenceAssessmentsTable.$inferSelect;
