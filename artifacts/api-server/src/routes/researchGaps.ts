import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import {
  db,
  researchGapsTable,
  inventionsTable,
  evidenceItemsTable,
} from "@workspace/db";
import { CreateResearchGapBody, UpdateResearchGapParams, UpdateResearchGapBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

router.get(
  "/research-gaps",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { status } = req.query;
    let rows = await db.select().from(researchGapsTable).orderBy(desc(researchGapsTable.createdAt));
    if (typeof status === "string") rows = rows.filter((r) => r.status === status);
    res.json(rows);
  },
);

router.post(
  "/research-gaps",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateResearchGapBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(researchGapsTable)
      .values({
        id: newId("gap"),
        createdBy: req.userId as string,
        ...parsed.data,
        dueDate: parsed.data.dueDate ? new Date(parsed.data.dueDate) : undefined,
      })
      .returning();
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "research_gap.created",
      entityType: "research_gap",
      entityId: row.id,
    });
    res.status(201).json(row);
  },
);

/**
 * Deterministic (non-AI) internal-corpus gap scan: flags declared
 * inventions that have zero linked evidence (EVIDENCE_GAP) and inventions
 * that were never moved past DECLARED_UNVERIFIED (VALIDATION_GAP). This
 * intentionally covers only what can be verified directly from the
 * database — literature and implementation gaps require the AI-assisted
 * comparison/contribution flows and are logged with an honest note rather
 * than fabricated here.
 */
router.post(
  "/research-gaps/scan",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const inventions = await db.select().from(inventionsTable);
    const created = [];

    for (const inv of inventions) {
      const evidence = await db
        .select()
        .from(evidenceItemsTable)
        .where(eq(evidenceItemsTable.inventionId, inv.id));

      if (evidence.length === 0) {
        const [row] = await db
          .insert(researchGapsTable)
          .values({
            id: newId("gap"),
            gapCategory: "EVIDENCE_GAP",
            gapType: "missing_evidence",
            relatedEntityType: "invention",
            relatedEntityId: inv.id,
            severity: "high",
            explanation: `Invention "${inv.title}" has no linked evidence items.`,
            recommendedAction: "Attach a source excerpt or mark as insufficient evidence.",
            createdBy: req.userId as string,
          })
          .returning();
        created.push(row);
      }

      if (inv.status === "DECLARED_UNVERIFIED") {
        const [row] = await db
          .insert(researchGapsTable)
          .values({
            id: newId("gap"),
            gapCategory: "VALIDATION_GAP",
            gapType: "missing_validation",
            relatedEntityType: "invention",
            relatedEntityId: inv.id,
            severity: "medium",
            explanation: `Invention "${inv.title}" is still DECLARED_UNVERIFIED — no validation record exists yet.`,
            recommendedAction: "Record a validation (runtime test, code review, or expert review).",
            createdBy: req.userId as string,
          })
          .returning();
        created.push(row);
      }
    }

    res.json({ createdCount: created.length, gaps: created });
  },
);

router.patch(
  "/research-gaps/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = UpdateResearchGapParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdateResearchGapBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [updated] = await db
      .update(researchGapsTable)
      .set(body.data)
      .where(eq(researchGapsTable.id, params.data.id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Gap not found" });
      return;
    }
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "research_gap.updated",
      entityType: "research_gap",
      entityId: updated.id,
      metadata: body.data,
    });
    res.json(updated);
  },
);

export default router;
