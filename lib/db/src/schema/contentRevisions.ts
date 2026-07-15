import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Revision model shared by research-contribution recompute and publication
// re-draft (Phase 6). Both are "propose, never silently overwrite"
// workflows: a recompute/redraft always creates a new revision row instead
// of mutating the live entity, and only an explicit founder/reviewer
// approval copies the proposed fields onto the live row. This is why both
// tables share one status vocabulary and one shape — they are the same
// safety pattern applied to two entities.
export const REVISION_STATUSES = [
  "DRAFT",
  "PROPOSED",
  "FOUNDER_REVIEW_REQUIRED",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
] as const;
export type RevisionStatus = (typeof REVISION_STATUSES)[number];

// A proposed update to a research_contributions row. previousVersion/
// proposedVersion are full snapshots (not diffs) of the fields under
// consideration, so a founder can always see exactly what changed and the
// UI can render a full compare view without re-deriving state. changedFields
// / unchangedFields are computed at write time for the same reason —
// convenience for the reviewer, not authoritative (previousVersion/
// proposedVersion always win over them).
export const contributionRevisionsTable = pgTable("contribution_revisions", {
  id: text("id").primaryKey(),
  contributionId: text("contribution_id").notNull(),
  previousVersion: jsonb("previous_version").notNull(),
  proposedVersion: jsonb("proposed_version").notNull(),
  sourceAnalysisVersion: text("source_analysis_version"),
  invalidationRecordId: text("invalidation_record_id"),
  evidenceIds: text("evidence_ids").array(),
  citationIds: text("citation_ids").array(),
  changedFields: text("changed_fields").array().notNull(),
  unchangedFields: text("unchanged_fields").array().notNull(),
  rationale: text("rationale").notNull(),
  aiAssistanceDisclosure: text("ai_assistance_disclosure"),
  status: text("status").notNull().default("DRAFT"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewNotes: text("review_notes"),
  auditEventId: text("audit_event_id"),
  // Optional reviewer assignment for the Global Revision Inbox — same
  // convention as research_gaps.assignee. Purely advisory (who should look
  // at this next); never gates approve/reject/restore authorization.
  assignedReviewer: text("assigned_reviewer"),
});

// A proposed re-draft of a publication_candidates row. Same shape/safety
// contract as contributionRevisionsTable — see comment above.
export const publicationRevisionsTable = pgTable("publication_revisions", {
  id: text("id").primaryKey(),
  publicationCandidateId: text("publication_candidate_id").notNull(),
  previousVersion: jsonb("previous_version").notNull(),
  proposedVersion: jsonb("proposed_version").notNull(),
  sourceAnalysisVersion: text("source_analysis_version"),
  invalidationRecordId: text("invalidation_record_id"),
  changedEvidenceIds: text("changed_evidence_ids").array(),
  changedInventionIds: text("changed_invention_ids").array(),
  changedContributionSummary: text("changed_contribution_summary"),
  removedSupport: jsonb("removed_support"), // string[] — human-readable removed evidence/support notes
  newSupport: jsonb("new_support"), // string[] — human-readable new evidence/support notes
  changedFields: text("changed_fields").array().notNull(),
  unchangedFields: text("unchanged_fields").array().notNull(),
  rationale: text("rationale").notNull(),
  aiAssistanceDisclosure: text("ai_assistance_disclosure"),
  status: text("status").notNull().default("DRAFT"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewNotes: text("review_notes"),
  auditEventId: text("audit_event_id"),
  assignedReviewer: text("assigned_reviewer"),
});

export const insertContributionRevisionSchema = createInsertSchema(contributionRevisionsTable).omit({
  id: true,
  createdAt: true,
});
export const insertPublicationRevisionSchema = createInsertSchema(publicationRevisionsTable).omit({
  id: true,
  createdAt: true,
});

export type ContributionRevision = typeof contributionRevisionsTable.$inferSelect;
export type PublicationRevision = typeof publicationRevisionsTable.$inferSelect;
export type InsertContributionRevision = z.infer<typeof insertContributionRevisionSchema>;
export type InsertPublicationRevision = z.infer<typeof insertPublicationRevisionSchema>;
