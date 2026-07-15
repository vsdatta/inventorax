import {
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Full node taxonomy for the InventoraX typed research knowledge graph.
// Not every node type has its own table (e.g. class/function/book) —
// entity_links can reference any of them by a stable string id supplied by
// whatever process discovers them (extraction, forensic audit, manual
// entry, or a dedicated table's row id) so the graph is satisfiable
// incrementally without a schema migration per new node type.
export const KNOWLEDGE_GRAPH_ENTITY_TYPES = [
  "project",
  "repository",
  "source_file",
  "source_version",
  "source_chunk",
  "code_file",
  "code_symbol",
  "mechanism",
  "invention",
  "invention_candidate",
  "invention_family",
  "patent_record",
  "evidence_item",
  "research_domain",
  "research_theme",
  "research_contribution",
  "research_question",
  "methodology",
  "experiment",
  "validation_result",
  "book",
  "chapter",
  "publication",
  "dissertation_chapter",
  "doctoral_volume",
  "product",
  "organization",
  "person",
  "deployment",
  "test",
  "decision",
  "timeline_event",
  // Impact/dependency graph (Phase 4): architecture components had no node
  // type of their own before, even though code_symbol -> architecture ->
  // mechanism -> ... is the backbone of "what does this file change affect".
  "architecture_component",
  // legacy Phase-2 aliases kept for backward compatibility with existing rows
  "file",
  "class",
  "function",
  "candidate",
  "patent_family",
  "commercial_product",
  "source",
] as const;

// Full Phase 3 relationship taxonomy.
export const GRAPH_RELATIONSHIP_TYPES = [
  "IMPLEMENTS",
  "USES",
  "DEPENDS_ON",
  "DERIVED_FROM",
  "IMPROVES",
  "VARIATION_OF",
  "DUPLICATE_OF",
  "PARENT_OF",
  "CHILD_OF",
  "RELATED_TO",
  "DESCRIBED_IN",
  "SUPPORTED_BY",
  "VALIDATED_BY",
  "TESTED_BY",
  "CONTRADICTED_BY",
  "IMPLEMENTED_IN",
  "DOCUMENTED_IN",
  "CITED_IN",
  "PATENT_LINKED_TO",
  "COMMERCIALIZED_BY",
  "CONTRIBUTES_TO",
  "PART_OF",
  "PRECEDES",
  "SUCCEEDS",
  "INSPIRED_BY",
  "GENERATED_FROM",
  "REQUIRES_EVIDENCE",
  "REQUIRES_REVIEW",
  // Impact/dependency graph (Phase 4) additions — every other required
  // relationship in the build prompt maps onto an existing type above
  // (e.g. EVIDENCES/VALIDATES/CONTRADICTS -> SUPPORTED_BY/VALIDATED_BY/
  // CONTRADICTED_BY, AFFECTS/IMPACTS are computed at query time rather than
  // persisted, SUBCOMPONENT_OF -> PART_OF, CITED_BY/DESCRIBED_IN already
  // exist as CITED_IN/DESCRIBED_IN). Only two are genuinely new concepts:
  "CONTAINS", // e.g. a source file CONTAINS a code symbol
  "MATCHES", // a candidate's nearest-match to an existing invention, pre-review
] as const;

// Legacy lowercase relations from Phase 2 — still accepted so existing rows
// keep validating; new writes should prefer GRAPH_RELATIONSHIP_TYPES.
export const KNOWLEDGE_GRAPH_RELATIONS = [
  ...GRAPH_RELATIONSHIP_TYPES,
  "contains",
  "implements",
  "derived_from",
  "evidences",
  "cites",
  "part_of",
  "supersedes",
  "duplicates",
  "related_to",
] as const;

// Typed, queryable, evidence-linked research knowledge graph edge. Edges are
// append-only in spirit: "deleting" one should set active=false (via
// PATCH) rather than a hard delete, so the graph's audit history stays
// intact. Hard DELETE remains available for genuine mistakes and is itself
// audit-logged.
export const entityLinksTable = pgTable("entity_links", {
  id: text("id").primaryKey(),
  sourceType: text("source_type").notNull(),
  sourceId: text("source_id").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  relation: text("relation").notNull(),
  description: text("description"),
  evidenceStrength: text("evidence_strength").default("UNVERIFIED"), // reuses EVIDENCE_STATUSES vocabulary
  confidence: text("confidence").default("low"), // low|medium|high
  supportingEvidenceIds: text("supporting_evidence_ids").array(),
  citationIds: text("citation_ids").array(),
  notes: text("notes"),
  createdBy: text("created_by"),
  reviewedBy: text("reviewed_by"),
  reviewStatus: text("review_status").notNull().default("unreviewed"), // unreviewed|reviewed|rejected
  version: integer("version").notNull().default(1),
  active: boolean("active").notNull().default(true),
  // Impact/dependency graph (Phase 4): scopes an edge to the project/version
  // it was derived from (nullable — most knowledge-graph edges aren't
  // project-scoped), records how it was produced so a founder/reviewer can
  // tell a deterministic backfill apart from an AI-extracted guess, which
  // analysis run produced it (so a later re-analysis can tell "this edge is
  // from an old version" without deleting history), and when it was
  // invalidated (distinct from `active`: invalidatedAt records *why/when* a
  // source change stopped supporting this edge, `active` is the resulting
  // boolean gate most reads should filter on).
  projectId: text("project_id"),
  extractionMethod: text("extraction_method").notNull().default("manual"), // manual|ai_extracted|backfill_deterministic
  analysisVersion: text("analysis_version"),
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertEntityLinkSchema = createInsertSchema(
  entityLinksTable,
).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertEntityLink = z.infer<typeof insertEntityLinkSchema>;
export type EntityLink = typeof entityLinksTable.$inferSelect;
