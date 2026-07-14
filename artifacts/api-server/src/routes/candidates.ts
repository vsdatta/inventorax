import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import {
  db,
  inventionCandidatesTable,
  inventionsTable,
  evidenceItemsTable,
  reviewDecisionsTable,
} from "@workspace/db";
import {
  GetCandidateParams,
  ListCandidatesParams,
  ReviewCandidateBody,
  ReviewCandidateParams,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";

const router: IRouter = Router();

router.get(
  "/candidates",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { status, projectId } = req.query;
    const conditions = [];
    if (typeof status === "string")
      conditions.push(eq(inventionCandidatesTable.status, status));
    if (typeof projectId === "string")
      conditions.push(eq(inventionCandidatesTable.projectId, projectId));

    const rows = await db
      .select()
      .from(inventionCandidatesTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(inventionCandidatesTable.createdAt));
    res.json(rows);
  },
);

router.get(
  "/candidates/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetCandidateParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [candidate] = await db
      .select()
      .from(inventionCandidatesTable)
      .where(eq(inventionCandidatesTable.id, params.data.id));
    if (!candidate) {
      res.status(404).json({ error: "Candidate not found" });
      return;
    }
    const evidence = await db
      .select()
      .from(evidenceItemsTable)
      .where(eq(evidenceItemsTable.candidateId, candidate.id));
    res.json({ ...candidate, evidence });
  },
);

// Every candidate transition happens ONLY through this founder-gated
// endpoint. Nothing auto-registers an invention.
router.post(
  "/candidates/:id/review",
  requireAuth,
  requireRole(["RESEARCH_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = ReviewCandidateParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = ReviewCandidateBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }

    const [candidate] = await db
      .select()
      .from(inventionCandidatesTable)
      .where(eq(inventionCandidatesTable.id, params.data.id));
    if (!candidate) {
      res.status(404).json({ error: "Candidate not found" });
      return;
    }

    const previousStatus = candidate.status;
    const actorUserId = req.userId as string;
    const { action, notes, title, familyId, mergeIntoInventionId } = body.data;

    let newStatus = candidate.status;

    switch (action) {
      case "approve": {
        newStatus = "approved";
        const [invention] = await db
          .insert(inventionsTable)
          .values({
            id: newId("inv"),
            title: title ?? candidate.title,
            description: candidate.description,
            status: "DECLARED_UNVERIFIED",
            createdFromCandidateId: candidate.id,
            familyId: familyId ?? null,
          })
          .returning();
        await db
          .update(evidenceItemsTable)
          .set({ inventionId: invention.id })
          .where(eq(evidenceItemsTable.candidateId, candidate.id));
        break;
      }
      case "reject":
        newStatus = "rejected";
        break;
      case "duplicate":
        newStatus = "duplicate";
        if (mergeIntoInventionId) {
          await db
            .update(evidenceItemsTable)
            .set({ inventionId: mergeIntoInventionId })
            .where(eq(evidenceItemsTable.candidateId, candidate.id));
        }
        break;
      case "variation":
        newStatus = "variation";
        break;
      case "improvement":
        newStatus = "improvement";
        break;
      case "merge":
        newStatus = "merged";
        if (mergeIntoInventionId) {
          await db
            .update(evidenceItemsTable)
            .set({ inventionId: mergeIntoInventionId })
            .where(eq(evidenceItemsTable.candidateId, candidate.id));
        }
        break;
      case "request_evidence":
        newStatus = "needs_evidence";
        break;
      case "rename":
      case "assign_family":
      case "lock":
        // metadata-only actions; status unchanged
        break;
      default:
        res.status(400).json({ error: "Unsupported action" });
        return;
    }

    const [updated] = await db
      .update(inventionCandidatesTable)
      .set({
        status: newStatus,
        title: title ?? candidate.title,
        reviewedBy: actorUserId,
        reviewedAt: new Date(),
        reviewNotes: notes ?? candidate.reviewNotes,
      })
      .where(eq(inventionCandidatesTable.id, candidate.id))
      .returning();

    await db.insert(reviewDecisionsTable).values({
      id: newId("rev"),
      targetType: "candidate",
      targetId: candidate.id,
      action,
      actorUserId,
      notes: notes ?? null,
      previousStatus,
      newStatus,
    });

    await recordAuditEvent({
      actorUserId,
      action: `candidate.${action}`,
      entityType: "candidate",
      entityId: candidate.id,
      metadata: { previousStatus, newStatus },
    });
    await recordTimelineEvent({
      eventType: "founder_review_decision",
      relatedEntityType: "candidate",
      relatedEntityId: candidate.id,
      createdBy: actorUserId,
      notes: `Candidate "${candidate.title}" reviewed: ${action} (${previousStatus} -> ${newStatus})`,
    });

    res.json(updated);
  },
);

export default router;
