import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import {
  db,
  sourceConflictsTable,
  inventionsTable,
} from "@workspace/db";
import {
  CreateConflictBody,
  ResolveConflictParams,
  ResolveConflictBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";
import { groundedJsonCompletion } from "../lib/researchAI";
import { db as _db, researchDecisionsTable } from "@workspace/db";

const router: IRouter = Router();

router.get(
  "/conflicts",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { status } = req.query;
    let rows = await db
      .select()
      .from(sourceConflictsTable)
      .orderBy(desc(sourceConflictsTable.createdAt));
    if (typeof status === "string") rows = rows.filter((r) => r.status === status);
    res.json(rows);
  },
);

router.post(
  "/conflicts",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateConflictBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [row] = await db
      .insert(sourceConflictsTable)
      .values({ id: newId("conf"), createdBy: req.userId as string, ...parsed.data })
      .returning();
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "conflict.created",
      entityType: "source_conflict",
      entityId: row.id,
    });
    res.status(201).json(row);
  },
);

/**
 * Heuristic conflict scan: compares invention titles for near-duplicate
 * text where descriptions materially disagree (a cheap, explainable proxy
 * for "two sources disagree about the same thing"). This is deliberately a
 * scoped heuristic rather than a full NLP pipeline — every conflict it
 * creates lands in the founder review queue as OPEN, nothing is silently
 * resolved.
 */
router.post(
  "/conflicts/scan",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const inventions = await db.select().from(inventionsTable);
    const created = [];

    for (let i = 0; i < inventions.length; i++) {
      for (let j = i + 1; j < inventions.length; j++) {
        const a = inventions[i];
        const b = inventions[j];
        const titleSim = jaccard(a.title.toLowerCase(), b.title.toLowerCase());
        if (titleSim > 0.5 && a.description !== b.description) {
          const [row] = await db
            .insert(sourceConflictsTable)
            .values({
              id: newId("conf"),
              conflictType: "invention_title_mismatch",
              relatedEntityType: "invention",
              relatedEntityId: a.id,
              sourceAId: a.id,
              sourceAExcerpt: a.description.slice(0, 500),
              sourceBId: b.id,
              sourceBExcerpt: b.description.slice(0, 500),
              description: `Inventions "${a.title}" and "${b.title}" have highly similar titles (${(titleSim * 100).toFixed(0)}% word overlap) but different descriptions.`,
              severity: "medium",
              recommendedResolution:
                "Founder review: confirm whether these are the same invention (merge), a variation, or genuinely distinct.",
              createdBy: req.userId as string,
            })
            .returning();
          created.push(row);
        }
      }
    }

    res.json({ createdCount: created.length, conflicts: created });
  },
);

router.patch(
  "/conflicts/:id",
  requireAuth,
  requireRole([]),
  async (req: Request, res: Response): Promise<void> => {
    if (req.userRole !== "FOUNDER") {
      res.status(403).json({ error: "Only FOUNDER may resolve a source conflict" });
      return;
    }
    const params = ResolveConflictParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = ResolveConflictBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [existing] = await db
      .select()
      .from(sourceConflictsTable)
      .where(eq(sourceConflictsTable.id, params.data.id));
    if (!existing) {
      res.status(404).json({ error: "Conflict not found" });
      return;
    }

    const [updated] = await db
      .update(sourceConflictsTable)
      .set({
        status: body.data.status,
        resolutionNotes: body.data.resolutionNotes ?? existing.resolutionNotes,
        resolvedBy: req.userId as string,
        resolvedAt: new Date(),
      })
      .where(eq(sourceConflictsTable.id, existing.id))
      .returning();

    await _db.insert(researchDecisionsTable).values({
      id: newId("rd"),
      entityType: "source_conflict",
      entityId: existing.id,
      previousState: existing,
      newState: updated,
      rationale: body.data.resolutionNotes ?? `Conflict marked ${body.data.status}`,
      finalDecisionMaker: req.userId as string,
      reversible: "no",
    });

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "conflict.resolved",
      entityType: "source_conflict",
      entityId: existing.id,
      metadata: { status: body.data.status },
    });
    await recordTimelineEvent({
      eventType: "founder_review_decision",
      relatedEntityType: "source_conflict",
      relatedEntityId: existing.id,
      createdBy: req.userId as string,
      notes: `Conflict resolved: ${body.data.status}`,
    });

    res.json(updated);
  },
);

function jaccard(a: string, b: string): number {
  const setA = new Set(a.split(/\W+/).filter(Boolean));
  const setB = new Set(b.split(/\W+/).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const w of setA) if (setB.has(w)) intersection++;
  return intersection / new Set([...setA, ...setB]).size;
}

// Placeholder export to keep groundedJsonCompletion imported for future use
// without an unused-import lint error if the AI scan isn't invoked yet.
void groundedJsonCompletion;

export default router;
