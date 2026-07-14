import { db, auditEventsTable } from "@workspace/db";
import { newId } from "./ids";

/**
 * Appends an immutable audit event. Never call db.update/delete on
 * auditEventsTable elsewhere — the log is append-only by convention.
 */
export async function recordAuditEvent(params: {
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: unknown;
}): Promise<void> {
  await db.insert(auditEventsTable).values({
    id: newId("audit"),
    actorUserId: params.actorUserId ?? null,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId ?? null,
    metadata: params.metadata ?? null,
  });
}
