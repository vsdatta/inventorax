import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, evidenceItemsTable } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

router.get(
  "/evidence",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { inventionId, candidateId } = req.query;
    const conditions = [];
    if (typeof inventionId === "string")
      conditions.push(eq(evidenceItemsTable.inventionId, inventionId));
    if (typeof candidateId === "string")
      conditions.push(eq(evidenceItemsTable.candidateId, candidateId));

    const rows = await db
      .select()
      .from(evidenceItemsTable)
      .where(conditions.length ? and(...conditions) : undefined);
    res.json(rows);
  },
);

export default router;
