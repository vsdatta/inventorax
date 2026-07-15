import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Invalidation engine (Phase 5): the impact graph (entity_links,
// computeImpactedEntities — see impactGraph.ts) already determines WHAT is
// affected by a change. This table is the durable, queryable record of
// WHAT MUST BE RECOMPUTED and WHY: one row per (entity, triggering change),
// created once a change is detected, resolved once the entity is actually
// recomputed. The causal fields (cause/entityType/entityId/previousState/
// newState/triggeringEntity/explanationChain) are never updated after
// insert — only `recomputedAt`/`recomputedBy`/`auditEventId`/`failedAt`/
// `errorMessage` are ever written after creation, so the causal history a
// founder sees via the change explainer can never be silently rewritten.
export const INVALIDATION_CAUSES = [
  "SOURCE_CHANGED",
  "FILE_MODIFIED",
  "FILE_REMOVED",
  "FILE_RENAMED",
  "SYMBOL_CHANGED",
  "ARCHITECTURE_CHANGED",
  "MECHANISM_CHANGED",
  "EVIDENCE_CHANGED",
  "CANDIDATE_CHANGED",
  "CONTRIBUTION_CHANGED",
  "MANUAL_OVERRIDE",
] as const;
export type InvalidationCause = (typeof INVALIDATION_CAUSES)[number];

// What this invalidation is about. Deliberately a small, real set — only
// entity types that actually have a recompute step today (see
// invalidationEngine.ts); do not add a type here without also adding the
// code that resolves it, or "waiting" counts on the change-intelligence
// panel would show entities that can never move to "recomputed".
export const INVALIDATION_ENTITY_TYPES = [
  "commercialization_readiness",
  "research_contribution",
  "publication_candidate",
] as const;
export type InvalidationEntityType = (typeof INVALIDATION_ENTITY_TYPES)[number];

export const invalidationRecordsTable = pgTable("invalidation_records", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  analysisVersion: text("analysis_version").notNull(),
  sourceRevision: text("source_revision").notNull(), // the sha256 (or audit-event id) of the change that caused this
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  cause: text("cause").notNull(),
  triggeringEntityType: text("triggering_entity_type"),
  triggeringEntityId: text("triggering_entity_id"),
  triggeringRevision: text("triggering_revision"),
  previousState: jsonb("previous_state"),
  newState: jsonb("new_state"),
  // Ordered list of human-readable hops for the change explainer, e.g.
  // ["File billing.ts modified", "Evidence captured from this source",
  // "Invention Widget X's readiness depends on that evidence"]. Built from
  // real computeImpactedEntities() output at write time — never invented.
  explanationChain: jsonb("explanation_chain").notNull(),
  auditEventId: text("audit_event_id"),
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }).notNull().defaultNow(),
  recomputedAt: timestamp("recomputed_at", { withTimezone: true }),
  recomputedBy: text("recomputed_by"),
  failedAt: timestamp("failed_at", { withTimezone: true }),
  errorMessage: text("error_message"),
});

export const insertInvalidationRecordSchema = createInsertSchema(invalidationRecordsTable).omit({
  id: true,
  invalidatedAt: true,
});
export type InsertInvalidationRecord = z.infer<typeof insertInvalidationRecordSchema>;
export type InvalidationRecord = typeof invalidationRecordsTable.$inferSelect;
