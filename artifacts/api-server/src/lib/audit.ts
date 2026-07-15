import { db, auditEventsTable, type AuditEvent } from "@workspace/db";
import { newId } from "./ids";

/** Anything with drizzle's `.insert(...)` — the module-level `db`, or a `db.transaction` callback's `tx`. */
type InsertExecutor = Pick<typeof db, "insert">;

/**
 * Appends an immutable audit event. Never call db.update/delete on
 * auditEventsTable elsewhere — the log is append-only by convention.
 * Pass `executor` (a transaction handle) when this call must be atomic with
 * other writes in the same request.
 *
 * Returns the inserted row so callers (e.g. jobNotifications.ts) can key a
 * durable idempotency check off this event's id without a second query.
 */
export async function recordAuditEvent(
  params: {
    actorUserId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: unknown;
  },
  executor: InsertExecutor = db,
): Promise<AuditEvent> {
  const [row] = await (executor as typeof db)
    .insert(auditEventsTable)
    .values({
      id: newId("audit"),
      actorUserId: params.actorUserId ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      metadata: params.metadata ?? null,
    })
    .returning();
  return row;
}
