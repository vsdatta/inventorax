import { db, timelineEventsTable } from "@workspace/db";
import { newId } from "./ids";

/**
 * Records a timeline event. Called from the same code paths that already
 * write audit_events so the timeline never drifts from the audit trail.
 * dateCertainty defaults to "DOCUMENTED" because these calls always fire at
 * the moment the event is observed by the system (as opposed to a manually
 * entered historical date, which should pass a lower certainty explicitly).
 */
export async function recordTimelineEvent(params: {
  eventType: string;
  date?: Date;
  dateCertainty?: string;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  evidenceIds?: string[] | null;
  confidence?: string | null;
  notes?: string | null;
  auditEventId?: string | null;
  createdBy?: string | null;
}): Promise<void> {
  await db.insert(timelineEventsTable).values({
    id: newId("tl"),
    eventType: params.eventType,
    date: params.date ?? new Date(),
    dateCertainty: params.dateCertainty ?? "DOCUMENTED",
    relatedEntityType: params.relatedEntityType ?? null,
    relatedEntityId: params.relatedEntityId ?? null,
    evidenceIds: params.evidenceIds ?? null,
    confidence: params.confidence ?? null,
    notes: params.notes ?? null,
    auditEventId: params.auditEventId ?? null,
    createdBy: params.createdBy ?? null,
  });
}
