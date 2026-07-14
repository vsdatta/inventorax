import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, researchDecisionsTable } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

// Read-only from the API's perspective — decisions are written by the
// engines that make them (research contributions, conflicts, publications,
// dissertation/book approvals), never directly by a client, so this memory
// stays a trustworthy record rather than something a client can rewrite.
router.get(
  "/research-decisions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { entityType, entityId } = req.query;
    const conditions = [];
    if (typeof entityType === "string") conditions.push(eq(researchDecisionsTable.entityType, entityType));
    if (typeof entityId === "string") conditions.push(eq(researchDecisionsTable.entityId, entityId));
    const rows = await db
      .select()
      .from(researchDecisionsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(researchDecisionsTable.createdAt));
    res.json(rows);
  },
);

export default router;
