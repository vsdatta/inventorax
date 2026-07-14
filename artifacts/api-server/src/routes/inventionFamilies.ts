import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, inventionsTable, inventionComparisonsTable, reviewDecisionsTable, type Invention, type InventionComparison } from "@workspace/db";
import { MergeInventionFamiliesBody, SplitInventionFromFamilyBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";

const router: IRouter = Router();

const familyKeyOf = (inv: Invention): string => inv.familyId ?? inv.id;

/** Thrown inside the merge transaction to abort it and map to an HTTP status once rolled back. */
class MergeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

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

    const familyOf = familyKeyOf;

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

/**
 * Merges two family groups into one, driven by a founder action in the
 * Family Explorer. `sourceFamilyId`/`targetFamilyId` are the group "keys"
 * as returned by GET /invention-families — either a real inventions.familyId
 * value, or (for a singleton) that invention's own id standing in for its
 * not-yet-assigned family. The resulting shared familyId is always the
 * target group's real familyId if it has one, otherwise the target group's
 * anchor invention id (which turns a singleton into the seed of a new,
 * real, shared family). Every member of the source group — and the target's
 * anchor if it was a singleton — gets that familyId written to it.
 */
router.post(
  "/invention-families/merge",
  requireAuth,
  requireRole(["RESEARCH_REVIEWER", "PATENT_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const body = MergeInventionFamiliesBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const { sourceFamilyId, targetFamilyId } = body.data;
    if (sourceFamilyId === targetFamilyId) {
      res.status(400).json({ error: "sourceFamilyId and targetFamilyId must differ" });
      return;
    }

    try {
      const updated = await db.transaction(async (tx) => {
        const inventions = await tx.select().from(inventionsTable);
        const sourceMembers = inventions.filter((inv) => familyKeyOf(inv) === sourceFamilyId);
        const targetMembers = inventions.filter((inv) => familyKeyOf(inv) === targetFamilyId);
        if (!sourceMembers.length) {
          throw new MergeError(404, "sourceFamilyId does not match any invention");
        }
        if (!targetMembers.length) {
          throw new MergeError(404, "targetFamilyId does not match any invention");
        }

        const resolvedFamilyId = targetMembers[0]!.familyId ?? targetMembers[0]!.id;
        const toUpdate = [
          ...sourceMembers,
          ...targetMembers.filter((inv) => inv.familyId !== resolvedFamilyId),
        ];

        const lockedMember = toUpdate.find((inv) => inv.lockedAt);
        if (lockedMember) {
          throw new MergeError(409, `Invention "${lockedMember.title}" is locked and cannot be reassigned`);
        }

        const updated: Invention[] = [];
        for (const inv of toUpdate) {
          const [row] = await tx
            .update(inventionsTable)
            .set({ familyId: resolvedFamilyId })
            .where(eq(inventionsTable.id, inv.id))
            .returning();
          if (row) updated.push(row);

          await tx.insert(reviewDecisionsTable).values({
            id: newId("rev"),
            targetType: "invention",
            targetId: inv.id,
            action: "assign_family",
            actorUserId: req.userId as string,
            notes: `familyId: ${inv.familyId ?? "(none)"} -> ${resolvedFamilyId}`,
            previousStatus: inv.status,
            newStatus: inv.status,
          });
        }

        await recordAuditEvent(
          {
            actorUserId: req.userId,
            action: "invention_family.merged",
            entityType: "invention_family",
            entityId: resolvedFamilyId,
            metadata: { sourceFamilyId, targetFamilyId, mergedInventionIds: toUpdate.map((i) => i.id) },
          },
          tx,
        );
        await recordTimelineEvent(
          {
            eventType: "founder_review_decision",
            relatedEntityType: "invention_family",
            relatedEntityId: resolvedFamilyId,
            createdBy: req.userId as string,
            notes: `Merged ${sourceMembers.length} invention(s) into family of "${targetMembers[0]!.title}"`,
          },
          tx,
        );

        return updated;
      });

      res.json(updated);
    } catch (error) {
      if (error instanceof MergeError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

/**
 * Splits a single invention back out of its family into its own singleton
 * family by clearing its familyId — the inverse of merge. Uses a dedicated
 * route rather than PATCH /inventions/:id because that endpoint's body
 * schema only accepts a string familyId (for assigning into a family), not
 * null (for clearing one).
 */
router.post(
  "/invention-families/split",
  requireAuth,
  requireRole(["RESEARCH_REVIEWER", "PATENT_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const body = SplitInventionFromFamilyBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const { inventionId } = body.data;

    try {
      const updated = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(inventionsTable)
          .where(eq(inventionsTable.id, inventionId));
        if (!existing) {
          throw new MergeError(404, "inventionId does not match any invention");
        }
        if (existing.lockedAt) {
          throw new MergeError(409, `Invention "${existing.title}" is locked and cannot be reassigned`);
        }
        if (!existing.familyId) {
          throw new MergeError(400, `Invention "${existing.title}" is not part of a shared family`);
        }

        const previousFamilyId = existing.familyId;
        const [row] = await tx
          .update(inventionsTable)
          .set({ familyId: null })
          .where(eq(inventionsTable.id, existing.id))
          .returning();
        if (!row) {
          throw new MergeError(404, "inventionId does not match any invention");
        }

        await tx.insert(reviewDecisionsTable).values({
          id: newId("rev"),
          targetType: "invention",
          targetId: existing.id,
          action: "assign_family",
          actorUserId: req.userId as string,
          notes: `familyId: ${previousFamilyId} -> (none)`,
          previousStatus: existing.status,
          newStatus: existing.status,
        });

        await recordAuditEvent(
          {
            actorUserId: req.userId,
            action: "invention_family.split",
            entityType: "invention_family",
            entityId: previousFamilyId,
            metadata: { inventionId: existing.id, previousFamilyId },
          },
          tx,
        );
        await recordTimelineEvent(
          {
            eventType: "founder_review_decision",
            relatedEntityType: "invention",
            relatedEntityId: existing.id,
            createdBy: req.userId as string,
            notes: `Split "${existing.title}" back out into its own family`,
          },
          tx,
        );

        return row;
      });

      res.json(updated);
    } catch (error) {
      if (error instanceof MergeError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

export default router;
