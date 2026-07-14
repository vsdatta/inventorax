import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, inventionsTable, evidenceItemsTable, reviewDecisionsTable } from "@workspace/db";
import {
  GetInventionParams,
  UpdateInventionBody,
  UpdateInventionParams,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";

const router: IRouter = Router();

router.get(
  "/inventions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { status, familyId } = req.query;
    const conditions = [];
    if (typeof status === "string") conditions.push(eq(inventionsTable.status, status));
    if (typeof familyId === "string")
      conditions.push(eq(inventionsTable.familyId, familyId));

    const rows = await db
      .select()
      .from(inventionsTable)
      .where(conditions.length ? and(...conditions) : undefined);
    res.json(rows);
  },
);

router.get(
  "/inventions/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetInventionParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [invention] = await db
      .select()
      .from(inventionsTable)
      .where(eq(inventionsTable.id, params.data.id));
    if (!invention) {
      res.status(404).json({ error: "Invention not found" });
      return;
    }
    const evidence = await db
      .select()
      .from(evidenceItemsTable)
      .where(eq(evidenceItemsTable.inventionId, invention.id));
    res.json({ ...invention, evidence });
  },
);

router.patch(
  "/inventions/:id",
  requireAuth,
  requireRole(["RESEARCH_REVIEWER", "PATENT_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = UpdateInventionParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdateInventionBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }

    const [existing] = await db
      .select()
      .from(inventionsTable)
      .where(eq(inventionsTable.id, params.data.id));
    if (!existing) {
      res.status(404).json({ error: "Invention not found" });
      return;
    }
    if (existing.lockedAt) {
      res.status(409).json({ error: "Invention is locked and cannot be modified" });
      return;
    }

    const { locked, patentLabel, ...rest } = body.data;
    const [updated] = await db
      .update(inventionsTable)
      .set({
        ...rest,
        patentLabel: patentLabel ?? existing.patentLabel,
        status: rest.aiAssistanceUsed !== undefined || rest.title
          ? existing.status === "DECLARED_UNVERIFIED"
            ? "EVIDENCE_LINKED"
            : existing.status
          : existing.status,
        lockedAt: locked ? new Date() : existing.lockedAt,
      })
      .where(eq(inventionsTable.id, existing.id))
      .returning();

    await db.insert(reviewDecisionsTable).values({
      id: newId("rev"),
      targetType: "invention",
      targetId: existing.id,
      action: locked
        ? "lock"
        : patentLabel && patentLabel !== existing.patentLabel
          ? "set_patent_label"
          : "update",
      actorUserId: req.userId as string,
      notes:
        patentLabel && patentLabel !== existing.patentLabel
          ? `patentLabel: ${existing.patentLabel} -> ${patentLabel}`
          : null,
      previousStatus: existing.status,
      newStatus: updated.status,
    });

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "invention.updated",
      entityType: "invention",
      entityId: existing.id,
    });
    await recordTimelineEvent({
      eventType: locked ? "founder_review_decision" : "candidate_reviewed",
      relatedEntityType: "invention",
      relatedEntityId: existing.id,
      createdBy: req.userId as string,
      notes: locked
        ? `Invention "${existing.title}" locked`
        : patentLabel && patentLabel !== existing.patentLabel
          ? `Invention "${existing.title}" patent label changed: ${existing.patentLabel} -> ${patentLabel}`
          : `Invention "${existing.title}" updated`,
    });

    res.json(updated);
  },
);

export default router;
