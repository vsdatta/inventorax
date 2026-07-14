import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Durable decision memory — distinct from audit_events (which is a generic
// action log). Every important, revisable-in-principle decision gets a full
// before/after + rationale record here so a future founder or agent can
// understand *why* something changed, not just *that* it changed.
export const researchDecisionsTable = pgTable("research_decisions", {
  id: text("id").primaryKey(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  previousState: jsonb("previous_state"),
  newState: jsonb("new_state"),
  rationale: text("rationale").notNull(),
  evidenceIds: text("evidence_ids").array(),
  founderInstruction: text("founder_instruction"),
  aiRecommendation: text("ai_recommendation"),
  finalDecisionMaker: text("final_decision_maker").notNull(),
  downstreamEffects: jsonb("downstream_effects"), // string[] or structured
  relatedRegeneratedArtifacts: text("related_regenerated_artifacts").array(),
  reversible: text("reversible").notNull().default("unknown"), // yes|no|unknown
  auditEventId: text("audit_event_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertResearchDecisionSchema = createInsertSchema(
  researchDecisionsTable,
).omit({ id: true, createdAt: true });
export type InsertResearchDecision = z.infer<typeof insertResearchDecisionSchema>;
export type ResearchDecision = typeof researchDecisionsTable.$inferSelect;
