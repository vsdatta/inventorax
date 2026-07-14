import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, dissertationPlansTable, bookPlansTable } from "@workspace/db";
import {
  CreateDissertationPlanBody,
  UpdateDissertationPlanParams,
  UpdateDissertationPlanBody,
  CreateBookPlanBody,
  UpdateBookPlanParams,
  UpdateBookPlanBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

// Dissertation/book plans are PLANNING ONLY per Phase 3 scope — chapters
// are stored as a jsonb map (not one row per chapter) since founders edit
// the whole structure as a unit; this is a deliberate simplification
// disclosed in the Phase 3 report rather than a full per-chapter relational
// model.
router.get(
  "/dissertation-plans",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db
      .select()
      .from(dissertationPlansTable)
      .orderBy(desc(dissertationPlansTable.createdAt));
    res.json(rows);
  },
);

router.post(
  "/dissertation-plans",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateDissertationPlanBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(dissertationPlansTable)
      .values({
        id: newId("diss"),
        createdBy: req.userId as string,
        ...parsed.data,
        chapters: parsed.data.chapters ?? [],
      })
      .returning();
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "dissertation_plan.created",
      entityType: "dissertation_plan",
      entityId: row.id,
    });
    res.status(201).json(row);
  },
);

router.patch(
  "/dissertation-plans/:id",
  requireAuth,
  requireRole(["ACADEMIC_REVIEWER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = UpdateDissertationPlanParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdateDissertationPlanBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    if (body.data.overallReadiness === "ready" && req.userRole !== "FOUNDER") {
      res.status(403).json({ error: "Only FOUNDER may mark a dissertation plan ready" });
      return;
    }
    const [updated] = await db
      .update(dissertationPlansTable)
      .set(body.data)
      .where(eq(dissertationPlansTable.id, params.data.id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Dissertation plan not found" });
      return;
    }
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "dissertation_plan.updated",
      entityType: "dissertation_plan",
      entityId: updated.id,
    });
    res.json(updated);
  },
);

router.get(
  "/book-plans",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db.select().from(bookPlansTable).orderBy(desc(bookPlansTable.createdAt));
    res.json(rows);
  },
);

router.post(
  "/book-plans",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateBookPlanBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(bookPlansTable)
      .values({
        id: newId("book"),
        createdBy: req.userId as string,
        ...parsed.data,
        chapters: parsed.data.chapters ?? [],
      })
      .returning();
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "book_plan.created",
      entityType: "book_plan",
      entityId: row.id,
    });
    res.status(201).json(row);
  },
);

router.patch(
  "/book-plans/:id",
  requireAuth,
  requireRole(["ACADEMIC_REVIEWER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = UpdateBookPlanParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdateBookPlanBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [existing] = await db.select().from(bookPlansTable).where(eq(bookPlansTable.id, params.data.id));
    if (!existing) {
      res.status(404).json({ error: "Book plan not found" });
      return;
    }
    const [updated] = await db
      .update(bookPlansTable)
      .set({ ...body.data, version: existing.version + 1 })
      .where(eq(bookPlansTable.id, params.data.id))
      .returning();
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "book_plan.updated",
      entityType: "book_plan",
      entityId: updated.id,
    });
    res.json(updated);
  },
);

export default router;
