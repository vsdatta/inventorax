import { Router, type IRouter, type Request, type Response } from "express";
import { asc, count, desc, eq } from "drizzle-orm";
import {
  db,
  inventionsTable,
  commercializationReadinessTable,
  commercializationPathsTable,
} from "@workspace/db";
import {
  GetInventionReadinessParams,
  ComputeInventionReadinessParams,
  ComputeStaleReadinessScoresQueryParams,
  ListCommercializationPathsQueryParams,
  CreateCommercializationPathBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import {
  computeCommercializationReadiness,
  getLastRelevantChangeAt,
} from "../lib/commercialization";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

router.get(
  "/inventions/:id/commercialization-readiness",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetInventionReadinessParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [latest] = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, params.data.id))
      .orderBy(desc(commercializationReadinessTable.computedAt))
      .limit(1);
    if (!latest) {
      res.status(404).json({ error: "No readiness score computed yet for this invention" });
      return;
    }
    const [invention] = await db
      .select()
      .from(inventionsTable)
      .where(eq(inventionsTable.id, params.data.id));
    if (!invention) {
      res.status(404).json({ error: "Invention not found" });
      return;
    }
    const lastRelevantChangeAt = await getLastRelevantChangeAt(invention);
    res.json({
      ...latest,
      lastRelevantChangeAt,
      stale: lastRelevantChangeAt > latest.computedAt,
    });
  },
);

router.post(
  "/inventions/:id/commercialization-readiness/compute",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = ComputeInventionReadinessParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [invention] = await db
      .select()
      .from(inventionsTable)
      .where(eq(inventionsTable.id, params.data.id));
    if (!invention) {
      res.status(404).json({ error: "Invention not found" });
      return;
    }
    const result = await computeCommercializationReadiness(invention);
    const [row] = await db
      .insert(commercializationReadinessTable)
      .values({
        id: newId("cread"),
        inventionId: invention.id,
        score: result.score,
        factors: result.factors,
        rationale: result.rationale,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "invention.readiness_computed",
      entityType: "invention",
      entityId: invention.id,
      metadata: { score: result.score },
    });
    res.status(201).json({ ...row, lastRelevantChangeAt: row.computedAt, stale: false });
  },
);

router.get(
  "/commercialization-readiness",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const inventions = await db.select().from(inventionsTable);

    const summaries = await Promise.all(
      inventions.map(async (invention) => {
        const [latest] = await db
          .select()
          .from(commercializationReadinessTable)
          .where(eq(commercializationReadinessTable.inventionId, invention.id))
          .orderBy(desc(commercializationReadinessTable.computedAt))
          .limit(1);
        const lastRelevantChangeAt = await getLastRelevantChangeAt(invention);

        if (!latest) {
          return {
            inventionId: invention.id,
            hasScore: false,
            score: null,
            computedAt: null,
            lastRelevantChangeAt,
            stale: true,
          };
        }

        return {
          inventionId: invention.id,
          hasScore: true,
          score: latest.score,
          computedAt: latest.computedAt,
          lastRelevantChangeAt,
          stale: lastRelevantChangeAt > latest.computedAt,
        };
      }),
    );

    res.json(summaries);
  },
);

router.post(
  "/commercialization-readiness/compute-stale",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const query = ComputeStaleReadinessScoresQueryParams.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: query.error.message });
      return;
    }
    const { limit, offset } = query.data;

    // Bound the amount of synchronous work per request: on a huge registry
    // this endpoint would otherwise load and re-check every invention (each
    // requiring several DB round-trips) in one unbounded request/response
    // cycle. Instead we sweep a fixed-size, deterministically-ordered batch
    // per call and tell the caller whether more remain, so callers (and the
    // UI) can warn founders and continue the sweep across multiple calls.
    const [{ totalInventionCount }] = await db
      .select({ totalInventionCount: count() })
      .from(inventionsTable);

    const inventions = await db
      .select()
      .from(inventionsTable)
      .orderBy(asc(inventionsTable.id))
      .limit(limit)
      .offset(offset);

    let checkedCount = 0;
    const results: Array<typeof commercializationReadinessTable.$inferSelect & {
      lastRelevantChangeAt: Date;
      stale: boolean;
    }> = [];

    for (const invention of inventions) {
      const [latest] = await db
        .select()
        .from(commercializationReadinessTable)
        .where(eq(commercializationReadinessTable.inventionId, invention.id))
        .orderBy(desc(commercializationReadinessTable.computedAt))
        .limit(1);
      if (!latest) continue;

      checkedCount += 1;
      const lastRelevantChangeAt = await getLastRelevantChangeAt(invention);
      if (lastRelevantChangeAt <= latest.computedAt) continue;

      const result = await computeCommercializationReadiness(invention);
      const [row] = await db
        .insert(commercializationReadinessTable)
        .values({
          id: newId("cread"),
          inventionId: invention.id,
          score: result.score,
          factors: result.factors,
          rationale: result.rationale,
        })
        .returning();

      await recordAuditEvent({
        actorUserId: req.userId,
        action: "invention.readiness_computed",
        entityType: "invention",
        entityId: invention.id,
        metadata: { score: result.score, bulk: true },
      });

      results.push({ ...row, lastRelevantChangeAt: row.computedAt, stale: false });
    }

    if (results.length > 0) {
      await recordAuditEvent({
        actorUserId: req.userId,
        action: "invention.readiness_bulk_recomputed",
        entityType: "invention",
        entityId: "bulk",
        metadata: { updatedCount: results.length, checkedCount },
      });
    }

    const nextOffset = offset + inventions.length;
    const hasMore = nextOffset < totalInventionCount;

    res.status(200).json({
      updatedCount: results.length,
      checkedCount,
      results,
      totalInventionCount,
      offset,
      limit,
      hasMore,
      nextOffset: hasMore ? nextOffset : null,
    });
  },
);

router.get(
  "/commercialization-paths",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const query = ListCommercializationPathsQueryParams.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ error: query.error.message });
      return;
    }
    const rows = await db
      .select()
      .from(commercializationPathsTable)
      .where(
        query.data.inventionId
          ? eq(commercializationPathsTable.inventionId, query.data.inventionId)
          : undefined,
      );
    res.json(rows);
  },
);

router.post(
  "/commercialization-paths",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const body = CreateCommercializationPathBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [row] = await db
      .insert(commercializationPathsTable)
      .values({ id: newId("cpath"), ...body.data })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "commercialization_path.created",
      entityType: "commercialization_path",
      entityId: row.id,
      metadata: { inventionId: body.data.inventionId, pathType: body.data.pathType },
    });
    res.status(201).json(row);
  },
);

export default router;
