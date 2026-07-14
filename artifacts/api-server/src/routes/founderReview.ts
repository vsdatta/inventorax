import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import {
  db,
  inventionCandidatesTable,
  inventionsTable,
  sourceConflictsTable,
  researchContributionsTable,
  researchGapsTable,
  inventionComparisonsTable,
} from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

const MERGE_WORTHY = new Set([
  "EXACT_DUPLICATE",
  "NEAR_DUPLICATE",
  "VARIATION",
  "IMPROVEMENT",
  "SUBCOMPONENT",
  "PARENT_CHILD",
]);

/**
 * Founder review command center: one queue aggregating everything that is
 * actually waiting on a founder decision, pulled live from the same tables
 * the dedicated pages already use (candidates, conflicts, reconciliation-
 * style invention status, research contributions, research gaps, duplicate
 * comparisons). Nothing here is synthesized — every count and item is a
 * direct read of an existing row.
 */
router.get(
  "/founder-review-queue",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const [
      pendingCandidates,
      needsEvidenceCandidates,
      openConflicts,
      requiresHumanReviewInventions,
      pendingContributions,
      pendingGaps,
      comparisons,
    ] = await Promise.all([
      db.select().from(inventionCandidatesTable).where(eq(inventionCandidatesTable.status, "pending")),
      db.select().from(inventionCandidatesTable).where(eq(inventionCandidatesTable.status, "needs_evidence")),
      db.select().from(sourceConflictsTable).where(eq(sourceConflictsTable.status, "OPEN")),
      db.select().from(inventionsTable).where(eq(inventionsTable.status, "REQUIRES_HUMAN_REVIEW")),
      db.select().from(researchContributionsTable).where(eq(researchContributionsTable.reviewStatus, "pending_review")),
      db.select().from(researchGapsTable).where(eq(researchGapsTable.founderReviewState, "pending")),
      db.select().from(inventionComparisonsTable),
    ]);

    const inventions = await db.select().from(inventionsTable);
    const inventionById = new Map(inventions.map((i) => [i.id, i]));
    const suggestedMerges = comparisons.filter((c) => {
      if (!MERGE_WORTHY.has(c.classification)) return false;
      const a = inventionById.get(c.inventionAId);
      const b = inventionById.get(c.inventionBId);
      if (!a || !b) return false;
      return (a.familyId ?? a.id) !== (b.familyId ?? b.id);
    });

    res.json({
      pendingCandidates: pendingCandidates.slice(0, 25),
      pendingCandidatesTotal: pendingCandidates.length,
      needsEvidenceCandidates: needsEvidenceCandidates.slice(0, 25),
      needsEvidenceCandidatesTotal: needsEvidenceCandidates.length,
      openConflicts: openConflicts.slice(0, 25),
      openConflictsTotal: openConflicts.length,
      requiresHumanReviewInventions: requiresHumanReviewInventions.slice(0, 25),
      requiresHumanReviewInventionsTotal: requiresHumanReviewInventions.length,
      pendingContributions: pendingContributions.slice(0, 25),
      pendingContributionsTotal: pendingContributions.length,
      pendingGaps: pendingGaps.slice(0, 25),
      pendingGapsTotal: pendingGaps.length,
      suggestedMerges: suggestedMerges.slice(0, 25),
      suggestedMergesTotal: suggestedMerges.length,
    });
  },
);

export default router;
