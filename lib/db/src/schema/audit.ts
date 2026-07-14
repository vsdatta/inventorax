import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Immutable, append-only log of every founder review action. Rows are never
// updated or deleted — history is reconstructed by replaying this table.
export const reviewDecisionsTable = pgTable("review_decisions", {
  id: text("id").primaryKey(),
  targetType: text("target_type").notNull(), // candidate|invention|project
  targetId: text("target_id").notNull(),
  action: text("action").notNull(), // approve|reject|merge|duplicate|variation|improvement|request_evidence|rename|assign_family|lock
  actorUserId: text("actor_user_id").notNull(),
  notes: text("notes"),
  previousStatus: text("previous_status"),
  newStatus: text("new_status"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertReviewDecisionSchema = createInsertSchema(
  reviewDecisionsTable,
).omit({ id: true, createdAt: true });
export type InsertReviewDecision = z.infer<typeof insertReviewDecisionSchema>;
export type ReviewDecision = typeof reviewDecisionsTable.$inferSelect;

// General-purpose immutable audit trail for every state-changing action in
// the system (uploads, extraction, exports, drive syncs, etc).
export const auditEventsTable = pgTable("audit_events", {
  id: text("id").primaryKey(),
  actorUserId: text("actor_user_id"),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertAuditEventSchema = createInsertSchema(
  auditEventsTable,
).omit({ id: true, createdAt: true });
export type InsertAuditEvent = z.infer<typeof insertAuditEventSchema>;
export type AuditEvent = typeof auditEventsTable.$inferSelect;
