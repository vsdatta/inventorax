import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, citationsTable } from "@workspace/db";
import { CreateCitationBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

router.get(
  "/citations",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { sourceId } = req.query;
    let rows = await db.select().from(citationsTable).orderBy(desc(citationsTable.createdAt));
    if (typeof sourceId === "string") rows = rows.filter((r) => r.sourceId === sourceId);
    res.json(rows);
  },
);

router.post(
  "/citations",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateCitationBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(citationsTable)
      .values({
        id: newId("cite"),
        createdBy: req.userId as string,
        extractionDate: new Date(),
        ...parsed.data,
        locator: parsed.data.locator ?? {},
      })
      .returning();
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "citation.created",
      entityType: "citation",
      entityId: row.id,
    });
    res.status(201).json(row);
  },
);

export default router;
