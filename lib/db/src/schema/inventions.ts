import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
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
// Reconciled against the release requirements' exact "Allowed candidate
// labels" list (POTENTIAL_INVENTION_CANDIDATE, POSSIBLE_IMPROVEMENT,
// POSSIBLE_VARIATION, POSSIBLE_SUBCOMPONENT,
// POSSIBLE_PARENT_CHILD_RELATIONSHIP, REQUIRES_PRIOR_ART_REVIEW,
// REQUIRES_PATENT_COUNSEL, INSUFFICIENT_EVIDENCE) — every value from that
// list is represented here, in this table's existing lowercase_snake_case
// convention rather than renamed to upper case. "none" is intentionally
// additional (the default/no-label state, not itself a candidate label).
export const PATENT_LABELS = [
  "none",
  "invention_candidate", // == POTENTIAL_INVENTION_CANDIDATE
  "possible_improvement",
  "possible_variation",
  "possible_subcomponent",
  "possible_parent_child_relationship",
  "requires_prior_art_review",
  "requires_patent_counsel",
  "insufficient_evidence",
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

// Where a candidate row came from. Registry-import rows are exactly as
// unreviewed as audit-extracted ones — this is provenance only, it never
// changes how review works or skips founder review.
export const CANDIDATE_ORIGINS = ["audit_extracted", "registry_import"] as const;

// Unreviewed, machine-proposed inventions surfaced from extraction/forensic
// audit, OR rows brought in via a founder-uploaded registry CSV/spreadsheet
// (see registryImportBatchesTable). Either way, every candidate requires an
// explicit founder review action before it can become a real `inventions`
// row — a bulk registry import lands rows here, never directly in
// `inventions`, preserving the single founder-gated mutation path.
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
  origin: text("origin").notNull().default("audit_extracted"), // audit_extracted|registry_import
  portfolioId: text("portfolio_id"), // set only for origin=registry_import
  originalId: text("original_id"), // declared registry id, e.g. "INV-014"
  sourceDocument: text("source_document"), // free-text provenance note for the row, e.g. filename/column source
  importBatchId: text("import_batch_id"), // groups rows from one CSV upload; see registryImportBatchesTable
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

// One row per CSV/spreadsheet registry-import upload for a declared
// portfolio (see portfoliosTable). Never mutates `inventions` directly —
// it only ever produces `invention_candidates` rows (origin=registry_import)
// that then go through the exact same founder-gated review/promotion path
// as any audit-extracted candidate. `errors` records exactly which row
// failed and why, so malformed rows are reported rather than silently
// dropped or guessed at.
export const registryImportBatchesTable = pgTable("registry_import_batches", {
  id: text("id").primaryKey(),
  portfolioId: text("portfolio_id").notNull(),
  filename: text("filename").notNull(),
  uploadedBy: text("uploaded_by").notNull(),
  totalRows: integer("total_rows").notNull(),
  importedCount: integer("imported_count").notNull(),
  failedCount: integer("failed_count").notNull(),
  errors: text("errors").array(), // one formatted "row N: <reason>" string per failed row
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertRegistryImportBatchSchema = createInsertSchema(
  registryImportBatchesTable,
).omit({ createdAt: true });
export type InsertRegistryImportBatch = z.infer<
  typeof insertRegistryImportBatchSchema
>;
export type RegistryImportBatch = typeof registryImportBatchesTable.$inferSelect;
