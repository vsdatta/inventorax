import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const PUBLICATION_TYPES = [
  "journal_article",
  "conference_paper",
  "technical_report",
  "white_paper",
  "book_chapter",
  "monograph",
  "case_study",
  "workshop_paper",
  "dissertation_chapter",
] as const;

// Grounded publication candidates generated from an approved research
// contribution. Never claims peer review or acceptance happened.
export const publicationCandidatesTable = pgTable("publication_candidates", {
  id: text("id").primaryKey(),
  workingTitle: text("working_title").notNull(),
  contributionId: text("contribution_id").notNull(),
  abstractDraft: text("abstract_draft"),
  researchQuestionId: text("research_question_id"),
  supportingInventionIds: text("supporting_invention_ids").array(),
  evidenceIds: text("evidence_ids").array(),
  methodologyRequirements: text("methodology_requirements"),
  validationRequirements: text("validation_requirements"),
  publicationType: text("publication_type").notNull(),
  missingWork: text("missing_work"),
  readinessScore: integer("readiness_score"), // 0-100
  conflictWarnings: jsonb("conflict_warnings"), // string[]
  aiAssistanceDisclosure: text("ai_assistance_disclosure"),
  approvalStatus: text("approval_status").notNull().default("draft"), // draft|founder_approved|rejected
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// Planning-only (per Phase 3 scope) dissertation structure: a chapter map
// stored as jsonb rather than one row per chapter, since chapters are edited
// as a unit and don't need independent relational queries yet.
export const dissertationPlansTable = pgTable("dissertation_plans", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  // chapters: [{ chapterNumber, title, contributionIds, inventionIds,
  //   evidenceCoverage, missingMethodology, missingValidation, readinessStatus }]
  chapters: jsonb("chapters").notNull(),
  overallReadiness: text("overall_readiness").notNull().default("not_ready"), // not_ready|drafting|ready
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const bookPlansTable = pgTable("book_plans", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  thesis: text("thesis").notNull(),
  audience: text("audience"),
  // chapters: [{ title, sourceCoverage, evidenceGaps, duplicateFlag }]
  chapters: jsonb("chapters").notNull(),
  version: integer("version").notNull().default(1),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertPublicationCandidateSchema = createInsertSchema(
  publicationCandidatesTable,
).omit({ id: true, createdAt: true, updatedAt: true });
export const insertDissertationPlanSchema = createInsertSchema(
  dissertationPlansTable,
).omit({ id: true, createdAt: true, updatedAt: true });
export const insertBookPlanSchema = createInsertSchema(bookPlansTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type PublicationCandidate = typeof publicationCandidatesTable.$inferSelect;
export type DissertationPlan = typeof dissertationPlansTable.$inferSelect;
export type BookPlan = typeof bookPlansTable.$inferSelect;
export type InsertPublicationCandidate = z.infer<typeof insertPublicationCandidateSchema>;
export type InsertDissertationPlan = z.infer<typeof insertDissertationPlanSchema>;
export type InsertBookPlan = z.infer<typeof insertBookPlanSchema>;
