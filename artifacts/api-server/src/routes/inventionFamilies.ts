import { Router, type IRouter, type Request, type Response } from "express";
import { db, inventionsTable, inventionComparisonsTable, type Invention, type InventionComparison } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

/**
 * Groups registered inventions into families using the existing
 * inventions.familyId column, and attaches lineage edges from the existing
 * inventionComparisonsTable (already populated by POST
 * /invention-comparisons/compare). Inventions without a familyId are
 * returned as singleton families keyed by their own id — grouping never
 * invents a family relationship that founder review hasn't assigned.
 *
 * Comparisons whose two inventions land in different families are surfaced
 * separately as "suggestedMerges" — real evidence-backed signals (a
 * near-duplicate/variation/improvement/subcomponent/parent-child
 * classification) that a founder may want to act on by re-assigning family
 * membership, never an automatic merge.
 */
router.get(
  "/invention-families",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const [inventions, comparisons] = await Promise.all([
      db.select().from(inventionsTable),
      db.select().from(inventionComparisonsTable),
    ]);

    const familyOf = (inv: Invention): string => inv.familyId ?? inv.id;

    const familyMap = new Map<string, Invention[]>();
    for (const inv of inventions) {
      const key = familyOf(inv);
      const list = familyMap.get(key) ?? [];
      list.push(inv);
      familyMap.set(key, list);
    }

    const inventionById = new Map(inventions.map((i) => [i.id, i]));
    const suggestedMerges: Array<InventionComparison & { crossFamily: boolean }> = [];

    const families = [...familyMap.entries()].map(([familyId, members]) => {
      const memberIds = new Set(members.map((m) => m.id));
      const internalComparisons = comparisons.filter(
        (c) => memberIds.has(c.inventionAId) && memberIds.has(c.inventionBId),
      );
      return { familyId, members, internalComparisons };
    });

    const MERGE_WORTHY = new Set([
      "EXACT_DUPLICATE",
      "NEAR_DUPLICATE",
      "VARIATION",
      "IMPROVEMENT",
      "SUBCOMPONENT",
      "PARENT_CHILD",
    ]);
    for (const c of comparisons) {
      const a = inventionById.get(c.inventionAId);
      const b = inventionById.get(c.inventionBId);
      if (!a || !b) continue;
      if (!MERGE_WORTHY.has(c.classification)) continue;
      if (familyOf(a) === familyOf(b)) continue;
      suggestedMerges.push({ ...c, crossFamily: true });
    }

    res.json({ families, suggestedMerges });
  },
);

export default router;
