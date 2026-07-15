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
// `${jobRunId ?? auditEventId}:${eventType}:${recipientUserId}` (see
// jobNotifications.ts) — re-keyed to include jobRunId so pause/cancel/
// retry/resume cycles on the SAME project (which share a projectId but not
// a jobRunId) can never collide, while still being idempotent against a
// retried emit call for one specific transition.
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
    // Which execution attempt (see job_runs table) this notification is
    // about — nullable only for rows emitted before this column existed.
    jobRunId: text("job_run_id"),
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
