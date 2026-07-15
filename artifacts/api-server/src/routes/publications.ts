import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, publicationCandidatesTable, researchContributionsTable } from "@workspace/db";
import {
  CreatePublicationCandidateBody,
  UpdatePublicationCandidateParams,
  UpdatePublicationCandidateBody,
  ListPublicationRevisionsParams,
  ApprovePublicationRevisionParams,
  ApprovePublicationRevisionBody,
  RejectPublicationRevisionParams,
  RejectPublicationRevisionBody,
  RestorePublicationRevisionParams,
  RestorePublicationRevisionBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";
import { generatePublicationCandidateForContribution } from "../lib/publicationCandidates";
import { listPublicationRevisions } from "../lib/publicationRedraft";
import {
  approvePublicationRevision,
  rejectPublicationRevision,
  restorePublicationRevision,
} from "../lib/revisionReview";

const router: IRouter = Router();

router.get(
  "/publication-candidates",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db
      .select()
      .from(publicationCandidatesTable)
      .orderBy(desc(publicationCandidatesTable.createdAt));
    res.json(rows);
  },
);

/**
 * Generates a grounded publication candidate from an approved (canonical)
 * research contribution. Requires canonical status — publishing from an
 * unreviewed contribution would smuggle an unvetted claim into a citable
 * document.
 */
router.post(
  "/publication-candidates",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreatePublicationCandidateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [contribution] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, parsed.data.contributionId));
    if (!contribution) {
      res.status(404).json({ error: "Research contribution not found" });
      return;
    }
    if (contribution.reviewStatus !== "canonical") {
      res.status(400).json({
        error:
          "Only a canonical (founder-approved) research contribution can seed a publication candidate.",
      });
      return;
    }

    const { candidate, created } = await generatePublicationCandidateForContribution(contribution, {
      createdBy: req.userId as string,
      workingTitle: parsed.data.workingTitle,
      publicationType: parsed.data.publicationType,
      trigger: "manual",
    });

    res.status(created ? 201 : 200).json(candidate);
  },
);

router.patch(
  "/publication-candidates/:id",
  requireAuth,
  requireRole(["ACADEMIC_REVIEWER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = UpdatePublicationCandidateParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdatePublicationCandidateBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    if (body.data.approvalStatus === "founder_approved" && req.userRole !== "FOUNDER") {
      res.status(403).json({ error: "Only FOUNDER may approve a publication candidate" });
      return;
    }
    const [updated] = await db
      .update(publicationCandidatesTable)
      .set(body.data)
      .where(eq(publicationCandidatesTable.id, params.data.id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Publication candidate not found" });
      return;
    }

    if (body.data.approvalStatus === "founder_approved") {
      await recordTimelineEvent({
        eventType: "publication_draft",
        relatedEntityType: "publication_candidate",
        relatedEntityId: updated.id,
        createdBy: req.userId as string,
        notes: "Founder approved publication candidate",
      });
    }

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "publication_candidate.updated",
      entityType: "publication_candidate",
      entityId: updated.id,
      metadata: body.data,
    });
    res.json(updated);
  },
);

// --- Publication revisions (safe redraft history) ---
// publication.approve is a FOUNDER_ONLY_ACTION, so approve/restore are
// FOUNDER-gated the same as the manual approvalStatus PATCH above.
// ACADEMIC_REVIEWER may reject a proposed redraft (that's within their
// existing review authority) but cannot approve or restore.

router.get(
  "/publication-candidates/:id/revisions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = ListPublicationRevisionsParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const rows = await listPublicationRevisions(params.data.id);
    res.json(rows);
  },
);

router.post(
  "/publication-revisions/:id/approve",
  requireAuth,
  requireRole(["FOUNDER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = ApprovePublicationRevisionParams.safeParse(req.params);
    const body = ApprovePublicationRevisionBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      res.status(400).json({ error: (params.error ?? body.error)?.message });
      return;
    }
    try {
      const revision = await approvePublicationRevision(params.data.id, {
        actorUserId: req.userId as string,
        reviewNotes: body.data.reviewNotes,
      });
      res.json(revision);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(message.includes("not found") ? 404 : 409).json({ error: message });
    }
  },
);

router.post(
  "/publication-revisions/:id/reject",
  requireAuth,
  requireRole(["ACADEMIC_REVIEWER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = RejectPublicationRevisionParams.safeParse(req.params);
    const body = RejectPublicationRevisionBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      res.status(400).json({ error: (params.error ?? body.error)?.message });
      return;
    }
    try {
      const revision = await rejectPublicationRevision(params.data.id, {
        actorUserId: req.userId as string,
        reviewNotes: body.data.reviewNotes,
      });
      res.json(revision);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(message.includes("not found") ? 404 : 409).json({ error: message });
    }
  },
);

router.post(
  "/publication-revisions/:id/restore",
  requireAuth,
  requireRole(["FOUNDER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = RestorePublicationRevisionParams.safeParse(req.params);
    const body = RestorePublicationRevisionBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      res.status(400).json({ error: (params.error ?? body.error)?.message });
      return;
    }
    try {
      const revision = await restorePublicationRevision(params.data.id, {
        actorUserId: req.userId as string,
        reviewNotes: body.data.reviewNotes,
      });
      res.json(revision);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(message.includes("not found") ? 404 : 409).json({ error: message });
    }
  },
);

export default router;
