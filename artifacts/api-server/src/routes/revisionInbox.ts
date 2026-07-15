import { Router, type IRouter, type Request, type Response } from "express";
import {
  ListRevisionInboxQueryParams,
  BulkRejectRevisionInboxItemsBody,
  BulkAssignRevisionInboxReviewerBody,
  BulkMarkRevisionInboxReviewedBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole, loadRole } from "../middlewares/requireRole";
import {
  getAllRevisionInboxItems,
  applyRevisionInboxFilters,
  summarizeRevisionInbox,
  type RevisionInboxFilters,
} from "../lib/revisionInbox";
import {
  bulkRejectRevisions,
  bulkAssignReviewer,
  bulkMarkReviewedWithoutApproval,
} from "../lib/revisionInboxActions";

const router: IRouter = Router();

function toArrayParam(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

// Any authenticated role may read the inbox — matches the existing
// per-entity revision-list routes ("any authenticated reader can see
// revision history").
router.get("/revision-inbox", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const parsed = ListRevisionInboxQueryParams.safeParse({
    ...req.query,
    status: toArrayParam(req.query.status),
    kind: toArrayParam(req.query.kind),
    urgency: toArrayParam(req.query.urgency),
    contradictionOnly: req.query.contradictionOnly === "true" ? true : req.query.contradictionOnly === "false" ? false : undefined,
    weakenedEvidenceOnly:
      req.query.weakenedEvidenceOnly === "true" ? true : req.query.weakenedEvidenceOnly === "false" ? false : undefined,
    linkedInventionChangeOnly:
      req.query.linkedInventionChangeOnly === "true" ? true : req.query.linkedInventionChangeOnly === "false" ? false : undefined,
    minAgeDays: req.query.minAgeDays !== undefined ? Number(req.query.minAgeDays) : undefined,
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const filters: RevisionInboxFilters = parsed.data;
  const items = await getAllRevisionInboxItems();
  res.json(applyRevisionInboxFilters(items, filters));
});

router.get("/revision-inbox/summary", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  const items = await getAllRevisionInboxItems();
  res.json(summarizeRevisionInbox(items));
});

// Per-item authorization is enforced inside bulkRejectRevisions, mirroring
// the single-item reject routes exactly — this route only requires the
// caller be authenticated with a resolvable role, not a single fixed role,
// since a mixed batch's authorization depends on each item's kind.
router.post("/revision-inbox/bulk-reject", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const parsed = BulkRejectRevisionInboxItemsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const role = await loadRole(req.userId as string);
  const result = await bulkRejectRevisions(parsed.data.items, {
    actorUserId: req.userId as string,
    actorRole: role,
    reviewNotes: parsed.data.reviewNotes,
  });
  res.json(result);
});

router.post(
  "/revision-inbox/bulk-assign",
  requireAuth,
  requireRole(["ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const parsed = BulkAssignRevisionInboxReviewerBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const result = await bulkAssignReviewer(parsed.data.items, {
      actorUserId: req.userId as string,
      assignee: parsed.data.assignee,
    });
    res.json(result);
  },
);

router.post(
  "/revision-inbox/bulk-mark-reviewed",
  requireAuth,
  requireRole(["ADMIN", "RESEARCH_REVIEWER", "PATENT_REVIEWER", "ACADEMIC_REVIEWER"]),
  async (req: Request, res: Response): Promise<void> => {
    const parsed = BulkMarkRevisionInboxReviewedBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const result = await bulkMarkReviewedWithoutApproval(parsed.data.items, {
      actorUserId: req.userId as string,
      reviewNotes: parsed.data.reviewNotes,
    });
    res.json(result);
  },
);

export default router;
