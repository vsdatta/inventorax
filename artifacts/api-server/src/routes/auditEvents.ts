import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, auditEventsTable } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

router.get(
  "/audit-events",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { entityType, entityId, limit } = req.query;
    const conditions = [];
    if (typeof entityType === "string")
      conditions.push(eq(auditEventsTable.entityType, entityType));
    if (typeof entityId === "string")
      conditions.push(eq(auditEventsTable.entityId, entityId));

    const parsedLimit = typeof limit === "string" ? parseInt(limit, 10) : 200;

    const rows = await db
      .select()
      .from(auditEventsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(auditEventsTable.createdAt))
      .limit(Number.isFinite(parsedLimit) ? parsedLimit : 200);
    res.json(rows);
  },
);

export default router;
