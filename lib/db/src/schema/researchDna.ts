import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Research DNA hierarchy: Domain -> Theme -> Problem -> Question ->
// Contribution -> Mechanism -> Architecture -> Implementation -> Evidence ->
// Validation -> Limitations -> Patent Linkage -> Commercialization ->
// Publication. Domain/theme/problem/question are lightweight lookup
// entities; researchContributions is the entity founders actually review.

export const researchDomainsTable = pgTable("research_domains", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const researchThemesTable = pgTable("research_themes", {
  id: text("id").primaryKey(),
  domainId: text("domain_id").notNull(),
  name: text("name").notNull(),
  description: text("description"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const researchProblemsTable = pgTable("research_problems", {
  id: text("id").primaryKey(),
  themeId: text("theme_id").notNull(),
  statement: text("statement").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const researchQuestionsTable = pgTable("research_questions", {
  id: text("id").primaryKey(),
  problemId: text("problem_id").notNull(),
  question: text("question").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The core doctoral-level "what does this actually contribute to
// knowledge" record. Auto-suggested by grounded AI, but only becomes
// canonical after an explicit founder review (reviewStatus).
export const researchContributionsTable = pgTable("research_contributions", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  domainId: text("domain_id"),
  themeId: text("theme_id"),
  problemId: text("problem_id"),
  questionId: text("question_id"),
  mechanismSummary: text("mechanism_summary"),
  noveltyStatement: text("novelty_statement"),
  differentiationFromConventional: text("differentiation_from_conventional"),
  limitations: text("limitations"),
  evidenceIds: text("evidence_ids").array(),
  maturityScore: integer("maturity_score"), // 0-100, evidence coverage + validation
  publicationReadiness: text("publication_readiness"), // not_ready|drafting|ready
  recommendedNextActions: jsonb("recommended_next_actions"), // string[]
  autoSuggested: text("auto_suggested").notNull().default("no"), // yes|no
  suggestionRationale: text("suggestion_rationale"),
  confidence: text("confidence"), // low|medium|high
  reviewStatus: text("review_status").notNull().default("pending_review"), // pending_review|canonical|rejected
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// Many-to-many: one invention can support multiple contributions and vice versa.
export const contributionInventionLinksTable = pgTable(
  "contribution_invention_links",
  {
    id: text("id").primaryKey(),
    contributionId: text("contribution_id").notNull(),
    inventionId: text("invention_id").notNull(),
    role: text("role").notNull().default("supporting"), // primary|supporting
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const technicalMechanismsTable = pgTable("technical_mechanisms", {
  id: text("id").primaryKey(),
  inventionId: text("invention_id"),
  name: text("name").notNull(),
  description: text("description").notNull(),
  architectureNotes: text("architecture_notes"),
  evidenceIds: text("evidence_ids").array(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const validationRecordsTable = pgTable("validation_records", {
  id: text("id").primaryKey(),
  contributionId: text("contribution_id"),
  inventionId: text("invention_id"),
  method: text("method").notNull(), // e.g. runtime_test, code_review, expert_review
  result: text("result").notNull(),
  evidenceIds: text("evidence_ids").array(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const limitationRecordsTable = pgTable("limitation_records", {
  id: text("id").primaryKey(),
  contributionId: text("contribution_id"),
  inventionId: text("invention_id"),
  description: text("description").notNull(),
  severity: text("severity").notNull().default("moderate"), // minor|moderate|major
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const commercializationPathsTable = pgTable("commercialization_paths", {
  id: text("id").primaryKey(),
  inventionId: text("invention_id"),
  contributionId: text("contribution_id"),
  pathType: text("path_type").notNull(), // licensing|product|internal_tool|spinoff
  description: text("description").notNull(),
  status: text("status").notNull().default("proposed"), // proposed|active|shelved
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Rule-based, explainable commercialization-readiness score for an
// invention (0-100). Deliberately NOT AI-generated — every factor is a real,
// checkable signal already recorded elsewhere (evidence, disclosure,
// validation, patent-path progress), so the score never depends on AI
// availability and is always defensible to a founder. Each compute call
// inserts a new row so score history is preserved; callers read the most
// recent row per inventionId.
export const commercializationReadinessTable = pgTable(
  "commercialization_readiness",
  {
    id: text("id").primaryKey(),
    inventionId: text("invention_id").notNull(),
    score: integer("score").notNull(), // 0-100
    factors: jsonb("factors").notNull(), // [{ label, met, weight, detail }]
    rationale: text("rationale").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const publicationOpportunitiesTable = pgTable(
  "publication_opportunities",
  {
    id: text("id").primaryKey(),
    contributionId: text("contribution_id").notNull(),
    publicationType: text("publication_type").notNull(),
    notes: text("notes"),
    readinessScore: integer("readiness_score"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const insertResearchDomainSchema = createInsertSchema(researchDomainsTable).omit({ id: true, createdAt: true });
export const insertResearchThemeSchema = createInsertSchema(researchThemesTable).omit({ id: true, createdAt: true });
export const insertResearchProblemSchema = createInsertSchema(researchProblemsTable).omit({ id: true, createdAt: true });
export const insertResearchQuestionSchema = createInsertSchema(researchQuestionsTable).omit({ id: true, createdAt: true });
export const insertResearchContributionSchema = createInsertSchema(researchContributionsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertContributionInventionLinkSchema = createInsertSchema(contributionInventionLinksTable).omit({ id: true, createdAt: true });
export const insertTechnicalMechanismSchema = createInsertSchema(technicalMechanismsTable).omit({ id: true, createdAt: true });
export const insertValidationRecordSchema = createInsertSchema(validationRecordsTable).omit({ id: true, createdAt: true });
export const insertLimitationRecordSchema = createInsertSchema(limitationRecordsTable).omit({ id: true, createdAt: true });
export const insertCommercializationPathSchema = createInsertSchema(commercializationPathsTable).omit({ id: true, createdAt: true });
export const insertPublicationOpportunitySchema = createInsertSchema(publicationOpportunitiesTable).omit({ id: true, createdAt: true });
export const insertCommercializationReadinessSchema = createInsertSchema(commercializationReadinessTable).omit({ id: true, computedAt: true });

export type ResearchDomain = typeof researchDomainsTable.$inferSelect;
export type ResearchTheme = typeof researchThemesTable.$inferSelect;
export type ResearchProblem = typeof researchProblemsTable.$inferSelect;
export type ResearchQuestion = typeof researchQuestionsTable.$inferSelect;
export type ResearchContribution = typeof researchContributionsTable.$inferSelect;
export type ContributionInventionLink = typeof contributionInventionLinksTable.$inferSelect;
export type TechnicalMechanism = typeof technicalMechanismsTable.$inferSelect;
export type ValidationRecord = typeof validationRecordsTable.$inferSelect;
export type LimitationRecord = typeof limitationRecordsTable.$inferSelect;
export type CommercializationPath = typeof commercializationPathsTable.$inferSelect;
export type PublicationOpportunity = typeof publicationOpportunitiesTable.$inferSelect;
export type CommercializationReadiness = typeof commercializationReadinessTable.$inferSelect;
export type InsertCommercializationReadiness = z.infer<typeof insertCommercializationReadinessSchema>;
export type InsertResearchContribution = z.infer<typeof insertResearchContributionSchema>;
