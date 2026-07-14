import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Strict status taxonomy — inventions never auto-advance past
// DECLARED_UNVERIFIED without an explicit founder review decision.
export const INVENTION_STATUSES = [
  "DECLARED_UNVERIFIED",
  "UNDER_REVIEW",
  "EVIDENCE_LINKED",
  "VERIFIED",
  "DUPLICATE_OF_EXISTING",
  "VARIATION_OF_EXISTING",
  "IMPROVEMENT_OF_EXISTING",
  "REQUIRES_HUMAN_REVIEW",
  "REJECTED",
  "LOCKED",
] as const;

// Patent-support labels only — never a patentability determination. The
// system must never claim an invention "is patentable"; it may only flag
// where it stands in the patent-preparation workflow.
export const PATENT_LABELS = [
  "none",
  "invention_candidate",
  "requires_prior_art_review",
  "requires_patent_counsel",
] as const;

// Founder-facing, verified/registered inventions. Rows here are only ever
// created via an explicit review decision (see reviewDecisions) — never by
// automated extraction directly.
export const inventionsTable = pgTable("inventions", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  status: text("status").notNull().default("DECLARED_UNVERIFIED"),
  familyId: text("family_id"), // groups duplicates/variations/improvements
  patentLabel: text("patent_label").notNull().default("invention_candidate"),
  inventorshipDisclosure: text("inventorship_disclosure"),
  aiAssistanceUsed: text("ai_assistance_used").notNull().default("unknown"), // yes|no|unknown
  aiAssistanceNotes: text("ai_assistance_notes"),
  createdFromCandidateId: text("created_from_candidate_id"),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertInventionSchema = createInsertSchema(inventionsTable).omit(
  { createdAt: true, updatedAt: true },
);
export type InsertInvention = z.infer<typeof insertInventionSchema>;
export type Invention = typeof inventionsTable.$inferSelect;

// Unreviewed, machine-proposed inventions surfaced from extraction/forensic
// audit. Every candidate requires an explicit founder review action.
export const inventionCandidatesTable = pgTable("invention_candidates", {
  id: text("id").primaryKey(),
  projectId: text("project_id"),
  sourceId: text("source_id"),
  title: text("title").notNull(),
  description: text("description").notNull(),
  rationale: text("rationale"), // why the extractor flagged this
  similarInventionIds: text("similar_invention_ids").array(), // nearest-match ids
  status: text("status").notNull().default("pending"),
  // pending|approved|rejected|merged|duplicate|variation|improvement|needs_evidence
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewNotes: text("review_notes"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertInventionCandidateSchema = createInsertSchema(
  inventionCandidatesTable,
).omit({ createdAt: true });
export type InsertInventionCandidate = z.infer<
  typeof insertInventionCandidateSchema
>;
export type InventionCandidate = typeof inventionCandidatesTable.$inferSelect;
