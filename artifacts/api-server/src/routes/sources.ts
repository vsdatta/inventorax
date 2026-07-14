import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq } from "drizzle-orm";
import {
  db,
  sourcesTable,
  extractionJobsTable,
} from "@workspace/db";
import {
  ArchiveSourceParams,
  CreateSourceBody,
  GetSourceParams,
  ListExtractionJobsForSourceParams,
  RetryExtractionParams,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";
import { runExtractionJob } from "../lib/extraction";

const router: IRouter = Router();

router.get(
  "/sources",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { status, sourceType } = req.query;
    const conditions = [];
    if (typeof status === "string") conditions.push(eq(sourcesTable.status, status));
    if (typeof sourceType === "string")
      conditions.push(eq(sourcesTable.sourceType, sourceType));

    const rows = await db
      .select()
      .from(sourcesTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(sourcesTable.createdAt));
    res.json(rows);
  },
);

router.post(
  "/sources",
  requireAuth,
  requireRole(["CONTRIBUTOR", "RESEARCH_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateSourceBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const [source] = await db
      .insert(sourcesTable)
      .values({
        id: newId("src"),
        uploadedBy: req.userId as string,
        origin: "upload",
        retentionMode: parsed.data.retentionMode ?? "ephemeral",
        ...parsed.data,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "source.created",
      entityType: "source",
      entityId: source.id,
      metadata: { filename: source.filename, sourceType: source.sourceType },
    });
    await recordTimelineEvent({
      eventType: "source_ingested",
      relatedEntityType: "source",
      relatedEntityId: source.id,
      createdBy: req.userId as string,
      notes: `Source "${source.filename}" (${source.sourceType}) ingested`,
    });

    const [job] = await db
      .insert(extractionJobsTable)
      .values({ id: newId("job"), sourceId: source.id })
      .returning();

    // Fire-and-forget: extraction runs out-of-band and updates job/source
    // status as it progresses. Failures are captured on the job row, never
    // thrown back to the HTTP caller.
    void runExtractionJob(job.id).catch((err) => {
      req.log.error({ err }, "extraction job crashed");
    });

    res.status(201).json(source);
  },
);

router.get(
  "/sources/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetSourceParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, params.data.id));
    if (!source) {
      res.status(404).json({ error: "Source not found" });
      return;
    }
    res.json(source);
  },
);

router.get(
  "/sources/:id/extraction-jobs",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = ListExtractionJobsForSourceParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const rows = await db
      .select()
      .from(extractionJobsTable)
      .where(eq(extractionJobsTable.sourceId, params.data.id))
      .orderBy(desc(extractionJobsTable.createdAt));
    res.json(rows);
  },
);

router.post(
  "/sources/:id/extraction-jobs",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = RetryExtractionParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, params.data.id));
    if (!source) {
      res.status(404).json({ error: "Source not found" });
      return;
    }

    const [job] = await db
      .insert(extractionJobsTable)
      .values({ id: newId("job"), sourceId: source.id })
      .returning();

    void runExtractionJob(job.id).catch((err) => {
      req.log.error({ err }, "extraction job crashed");
    });

    res.status(201).json(job);
  },
);

router.post(
  "/sources/:id/archive",
  requireAuth,
  requireRole(["CONTRIBUTOR", "RESEARCH_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = ArchiveSourceParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, params.data.id));
    if (!source) {
      res.status(404).json({ error: "Source not found" });
      return;
    }

    const [updated] = await db
      .update(sourcesTable)
      .set({ status: "archived" })
      .where(eq(sourcesTable.id, source.id))
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "source.archived",
      entityType: "source",
      entityId: source.id,
      metadata: { filename: source.filename, previousStatus: source.status },
    });

    res.json(updated);
  },
);

export default router;
