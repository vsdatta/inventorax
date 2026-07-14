import { Router, type IRouter, type Request, type Response } from "express";
import { and, asc, eq } from "drizzle-orm";
import { db, timelineEventsTable } from "@workspace/db";
import { CreateTimelineEventBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

router.get(
  "/timeline",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { relatedEntityType, relatedEntityId, eventType } = req.query;
    const conditions = [];
    if (typeof relatedEntityType === "string")
      conditions.push(eq(timelineEventsTable.relatedEntityType, relatedEntityType));
    if (typeof relatedEntityId === "string")
      conditions.push(eq(timelineEventsTable.relatedEntityId, relatedEntityId));
    if (typeof eventType === "string")
      conditions.push(eq(timelineEventsTable.eventType, eventType));

    const rows = await db
      .select()
      .from(timelineEventsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(asc(timelineEventsTable.date));
    res.json(rows);
  },
);

router.post(
  "/timeline",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateTimelineEventBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(timelineEventsTable)
      .values({
        id: newId("tl"),
        createdBy: req.userId as string,
        ...parsed.data,
        date: new Date(parsed.data.date),
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "timeline_event.created",
      entityType: "timeline_event",
      entityId: row.id,
      metadata: parsed.data,
    });

    res.status(201).json(row);
  },
);

export default router;
