import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, publicationCandidatesTable, researchContributionsTable } from "@workspace/db";
import { CreatePublicationCandidateBody, UpdatePublicationCandidateParams, UpdatePublicationCandidateBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";
import { generatePublicationCandidateForContribution } from "../lib/publicationCandidates";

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

export default router;
