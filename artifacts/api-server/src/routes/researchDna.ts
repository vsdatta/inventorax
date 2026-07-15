import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import {
  db,
  researchDomainsTable,
  researchContributionsTable,
  contributionInventionLinksTable,
} from "@workspace/db";
import {
  CreateResearchDomainBody,
  CreateResearchContributionBody,
  GetResearchContributionParams,
  ReviewResearchContributionParams,
  ReviewResearchContributionBody,
  ListContributionRevisionsParams,
  ApproveContributionRevisionParams,
  ApproveContributionRevisionBody,
  RejectContributionRevisionParams,
  RejectContributionRevisionBody,
  RestoreContributionRevisionParams,
  RestoreContributionRevisionBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";
import { db as _db } from "@workspace/db";
import { researchDecisionsTable } from "@workspace/db";
import { generatePublicationCandidateForContribution } from "../lib/publicationCandidates";
import { listContributionRevisions } from "../lib/contributionRecompute";
import {
  approveContributionRevision,
  rejectContributionRevision,
  restoreContributionRevision,
} from "../lib/revisionReview";

const router: IRouter = Router();

router.get(
  "/research-domains",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db.select().from(researchDomainsTable);
    res.json(rows);
  },
);

router.post(
  "/research-domains",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateResearchDomainBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(researchDomainsTable)
      .values({ id: newId("dom"), createdBy: req.userId as string, ...parsed.data })
      .returning();
    res.status(201).json(row);
  },
);

router.get(
  "/research-contributions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { reviewStatus } = req.query;
    let rows = await db
      .select()
      .from(researchContributionsTable)
      .orderBy(desc(researchContributionsTable.createdAt));
    if (typeof reviewStatus === "string") {
      rows = rows.filter((r) => r.reviewStatus === reviewStatus);
    }
    res.json(rows);
  },
);

router.post(
  "/research-contributions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateResearchContributionBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { inventionIds, ...rest } = parsed.data;
    const [row] = await db
      .insert(researchContributionsTable)
      .values({ id: newId("contrib"), createdBy: req.userId as string, ...rest })
      .returning();

    for (const inventionId of inventionIds ?? []) {
      await db.insert(contributionInventionLinksTable).values({
        id: newId("cil"),
        contributionId: row.id,
        inventionId,
        role: "supporting",
      });
    }

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "research_contribution.created",
      entityType: "research_contribution",
      entityId: row.id,
      metadata: { autoSuggested: rest.autoSuggested ?? "no" },
    });
    await recordTimelineEvent({
      eventType: "research_contribution_created",
      relatedEntityType: "research_contribution",
      relatedEntityId: row.id,
      createdBy: req.userId as string,
    });

    res.status(201).json(row);
  },
);

router.get(
  "/research-contributions/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetResearchContributionParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [row] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, params.data.id));
    if (!row) {
      res.status(404).json({ error: "Contribution not found" });
      return;
    }
    const links = await db
      .select()
      .from(contributionInventionLinksTable)
      .where(eq(contributionInventionLinksTable.contributionId, row.id));
    res.json({ ...row, linkedInventionIds: links.map((l) => l.inventionId) });
  },
);

// Founder-gated review — canonical/rejected status is a founder-only
// decision per the InventoraX founder-gated review pattern.
router.patch(
  "/research-contributions/:id",
  requireAuth,
  requireRole(["RESEARCH_REVIEWER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = ReviewResearchContributionParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = ReviewResearchContributionBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [existing] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, params.data.id));
    if (!existing) {
      res.status(404).json({ error: "Contribution not found" });
      return;
    }

    const { action, notes, ...fieldEdits } = body.data;
    if ((action === "approve" || action === "reject") && req.userRole !== "FOUNDER") {
      res.status(403).json({
        error: "Only FOUNDER may approve or reject a research contribution",
      });
      return;
    }

    const reviewStatus =
      action === "approve" ? "canonical" : action === "reject" ? "rejected" : existing.reviewStatus;

    const [updated] = await db
      .update(researchContributionsTable)
      .set({
        ...fieldEdits,
        reviewStatus,
        reviewedBy: action !== "edit" ? (req.userId as string) : existing.reviewedBy,
        reviewedAt: action !== "edit" ? new Date() : existing.reviewedAt,
      })
      .where(eq(researchContributionsTable.id, existing.id))
      .returning();

    await _db.insert(researchDecisionsTable).values({
      id: newId("rd"),
      entityType: "research_contribution",
      entityId: existing.id,
      previousState: existing,
      newState: updated,
      rationale: notes ?? `Contribution ${action} by reviewer`,
      finalDecisionMaker: req.userId as string,
      reversible: action === "edit" ? "yes" : "unknown",
    });

    await recordAuditEvent({
      actorUserId: req.userId,
      action: `research_contribution.${action}`,
      entityType: "research_contribution",
      entityId: existing.id,
      metadata: { notes },
    });

    // A founder approving a contribution is the real decision here — once
    // it's canonical, drafting a publication candidate from it is pure
    // pipeline plumbing (same AI drafting call the manual endpoint makes),
    // so it happens automatically instead of requiring a separate
    // "generate publication candidate" click.
    if (action === "approve" && updated) {
      try {
        await generatePublicationCandidateForContribution(updated, {
          createdBy: req.userId as string,
          trigger: "auto_on_approval",
        });
      } catch (err) {
        req.log.error({ err, contributionId: existing.id }, "auto publication-candidate generation failed");
      }
    }

    res.json(updated);
  },
);

// --- Contribution revisions (safe recompute redraft history) ---
// Any authenticated reader can see the revision history; only FOUNDER can
// approve/reject/restore, since these are the same "propose, never silently
// overwrite" boundary as the manual contribution review above.

router.get(
  "/research-contributions/:id/revisions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = ListContributionRevisionsParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const rows = await listContributionRevisions(params.data.id);
    res.json(rows);
  },
);

router.post(
  "/contribution-revisions/:id/approve",
  requireAuth,
  requireRole(["FOUNDER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = ApproveContributionRevisionParams.safeParse(req.params);
    const body = ApproveContributionRevisionBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      res.status(400).json({ error: (params.error ?? body.error)?.message });
      return;
    }
    try {
      const revision = await approveContributionRevision(params.data.id, {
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
  "/contribution-revisions/:id/reject",
  requireAuth,
  requireRole(["FOUNDER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = RejectContributionRevisionParams.safeParse(req.params);
    const body = RejectContributionRevisionBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      res.status(400).json({ error: (params.error ?? body.error)?.message });
      return;
    }
    try {
      const revision = await rejectContributionRevision(params.data.id, {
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
  "/contribution-revisions/:id/restore",
  requireAuth,
  requireRole(["FOUNDER"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = RestoreContributionRevisionParams.safeParse(req.params);
    const body = RestoreContributionRevisionBody.safeParse(req.body ?? {});
    if (!params.success || !body.success) {
      res.status(400).json({ error: (params.error ?? body.error)?.message });
      return;
    }
    try {
      const revision = await restoreContributionRevision(params.data.id, {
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
