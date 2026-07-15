import { jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Founder-facing notifications for long-running Analyze Everything job
// completions (and any future job-style event). Deliberately thin: no job
// data is duplicated here beyond a measured snapshot taken at emit time —
// the canonical record stays the `projects` row + its `project.audit_*`
// audit_events row (auditEventId). This table exists ONLY because durable
// per-recipient seen/unseen/dismissed state cannot be derived from those
// tables (a project row has no concept of "has founder X seen this yet").
//
// Idempotency: dedupeKey is unique and is built from
// `${auditEventId}:${recipientUserId}` (see jobNotifications.ts) — the
// audit event backing a given completion/failure is itself created exactly
// once per run, so re-deriving notifications from it (e.g. on a retried
// emit call) can never create a duplicate row; the insert uses
// ON CONFLICT DO NOTHING.
export const notificationsTable = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    recipientUserId: text("recipient_user_id").notNull(),
    // ANALYSIS_COMPLETED|ANALYSIS_COMPLETED_WITH_WARNINGS|ANALYSIS_FAILED|
    // ANALYSIS_PAUSED|ANALYSIS_CANCELLED|FOUNDER_REVIEW_REQUIRED
    eventType: text("event_type").notNull(),
    projectId: text("project_id"),
    sourceId: text("source_id"),
    // Reference to the immutable audit_events row this notification
    // summarizes — never re-derive job facts by hand, always trace back
    // here for the authoritative record.
    auditEventId: text("audit_event_id"),
    // Measured-only snapshot for rendering without a join: mode, duration,
    // filesProcessed, filesSkipped, failures, candidatesFound,
    // evidenceCreated, revisionsProposed, founderReviewCount,
    // reportObjectPath, errorMessage, etc. See jobNotifications.ts for the
    // exact shape (NotificationPayload).
    payload: jsonb("payload").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Deterministic idempotency key — see class doc comment above.
    dedupeKey: text("dedupe_key").notNull(),
  },
  (table) => [unique("notifications_dedupe_key_unique").on(table.dedupeKey)],
);

export const insertNotificationSchema = createInsertSchema(notificationsTable).omit({
  createdAt: true,
});
export type InsertNotification = z.infer<typeof insertNotificationSchema>;
export type Notification = typeof notificationsTable.$inferSelect;

// Kept in sync by hand with the openapi NotificationEventType enum —
// see jobNotifications.ts for where each is decided.
export const NOTIFICATION_EVENT_TYPES = [
  "ANALYSIS_COMPLETED",
  "ANALYSIS_COMPLETED_WITH_WARNINGS",
  "ANALYSIS_FAILED",
  "ANALYSIS_PAUSED",
  "ANALYSIS_CANCELLED",
  "FOUNDER_REVIEW_REQUIRED",
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];
