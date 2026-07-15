import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq, inArray, sql, and } from "drizzle-orm";
import {
  db,
  projectsTable,
  sourcesTable,
  projectBatchesTable,
  codeSymbolsTable,
  auditEventsTable,
  type Project,
} from "@workspace/db";
import { CreateProjectBody, GetProjectParams } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { runProjectAudit } from "../lib/projectAudit";
import { createJobRun } from "../lib/jobRunControl";
import { computeImpactedEntities } from "../lib/impactGraph";
import {
  invalidateFromChangeSet,
  recomputeInvalidatedReadinessScores,
  recomputeInvalidatedResearchContributions,
  recomputeInvalidatedPublicationCandidates,
  getChangeIntelligenceSummary,
  explainInvalidation,
} from "../lib/invalidationEngine";

const router: IRouter = Router();

/**
 * Older completed projects were audited before Phase 4 (code symbol
 * extraction) shipped and never got a chance to populate code_symbols.
 * Re-Evaluate backfills them using retained intelligence, but founders need
 * a signal that it's worth running — hence codeSymbolCount on every Project
 * response, computed via a count-per-project subquery rather than a naive
 * join (which would multiply project rows by symbol count).
 */
async function withCodeSymbolCounts(rows: Project[]): Promise<Array<Project & { codeSymbolCount: number }>> {
  if (rows.length === 0) return [];
  const counts = await db
    .select({
      projectId: codeSymbolsTable.projectId,
      count: sql<number>`count(*)::int`,
    })
    .from(codeSymbolsTable)
    .where(inArray(codeSymbolsTable.projectId, rows.map((r) => r.id)))
    .groupBy(codeSymbolsTable.projectId);
  const countByProjectId = new Map(counts.map((c) => [c.projectId, c.count]));
  return rows.map((row) => ({ ...row, codeSymbolCount: countByProjectId.get(row.id) ?? 0 }));
}

router.get(
  "/projects",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db
      .select()
      .from(projectsTable)
      .orderBy(desc(projectsTable.createdAt));
    res.json(await withCodeSymbolCounts(rows));
  },
);

router.post(
  "/projects",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateProjectBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const [source] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, parsed.data.sourceId));
    if (!source) {
      res.status(400).json({ error: "sourceId does not reference a known source" });
      return;
    }
    if (source.sourceType !== "zip") {
      res.status(400).json({ error: "Project audits require a zip source" });
      return;
    }

    const id = newId("proj");
    const [project] = await db
      .insert(projectsTable)
      .values({
        id,
        sourceId: source.id,
        name: parsed.data.name,
        rootProjectId: id,
        versionNumber: 1,
        retentionMode: source.retentionMode,
        includeExcludedPaths: parsed.data.includeExcludedPaths ?? false,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "project.created",
      entityType: "project",
      entityId: project.id,
    });

    await createJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: req.userId as string,
      analysisMode: "full_rebuild",
    });

    void runProjectAudit(project.id).catch((err) => {
      req.log.error({ err }, "project audit crashed");
    });

    res.status(201).json(project);
  },
);

router.get(
  "/projects/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [project] = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, params.data.id));
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const [withCount] = await withCodeSymbolCounts([project]);
    res.json(withCount);
  },
);

router.get(
  "/projects/:id/batches",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const rows = await db
      .select()
      .from(projectBatchesTable)
      .where(eq(projectBatchesTable.projectId, params.data.id))
      .orderBy(projectBatchesTable.batchIndex);
    res.json(rows);
  },
);

// Impact/dependency graph (Phase 4): "View Impacted Entities" for this
// project's most recent detected change set — real graph/foreign-key
// traversal, not a re-run of AI extraction. Returns the latest
// source_change_detected event's file diff alongside what it provably
// impacts downstream, plus any schema gaps that made part of the chain
// uncomputable (see lib/impactGraph.ts).
router.get(
  "/projects/:id/impacted-entities",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [project] = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, params.data.id));
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const [changeEvent] = await db
      .select()
      .from(auditEventsTable)
      .where(
        and(
          eq(auditEventsTable.entityType, "project"),
          eq(auditEventsTable.entityId, project.id),
          eq(auditEventsTable.action, "source_change_detected"),
        ),
      )
      .orderBy(desc(auditEventsTable.createdAt))
      .limit(1);

    if (!changeEvent) {
      res.json({
        changeSet: null,
        impact: null,
        message: "No change-detection event recorded for this project version yet.",
      });
      return;
    }

    const metadata = changeEvent.metadata as {
      filesAdded: string[];
      filesModified: string[];
      filesRemoved: string[];
      filesRenamed: Array<{ from: string; to: string }>;
    };
    const changedFilePaths = [
      ...metadata.filesAdded,
      ...metadata.filesModified,
      ...metadata.filesRenamed.map((r) => r.to),
    ];

    const impact = await computeImpactedEntities(project.id, changedFilePaths);
    res.json({
      changeSet: metadata,
      impact,
    });
  },
);

/**
 * Change Intelligence panel data source: real counts from invalidation
 * tickets (waiting/recomputed/failed, per entity type) plus the current
 * impact-graph result for the latest change — no placeholder metrics.
 */
router.get(
  "/projects/:id/change-intelligence",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, params.data.id));
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const summary = await getChangeIntelligenceSummary(project.id);
    res.json(summary);
  },
);

/**
 * Founder-triggered scoped downstream processing (Phase 5): opens
 * invalidation tickets from the latest detected change (if not already
 * open) and resolves exactly those tickets — never a full-registry sweep.
 * Returns measured before/after counts, not estimates.
 */
router.post(
  "/projects/:id/process-invalidations",
  requireAuth,
  requireRole(["ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, params.data.id));
    if (!project) {
      res.status(404).json({ error: "Project not found" });
      return;
    }

    const startedAt = Date.now();
    const invalidation = await invalidateFromChangeSet(project.id);
    const readiness = await recomputeInvalidatedReadinessScores({ actorUserId: req.userId });
    const contributions = await recomputeInvalidatedResearchContributions({ actorUserId: req.userId });
    const publications = await recomputeInvalidatedPublicationCandidates({ actorUserId: req.userId });
    const durationMs = Date.now() - startedAt;

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "project.invalidations_processed",
      entityType: "project",
      entityId: project.id,
      metadata: { invalidation, readiness, contributions, publications, durationMs },
    });

    res.json({ invalidation, readiness, contributions, publications, durationMs });
  },
);

/** Generic change explainer (Phase 5, Section 7): "why is this entity stale". */
router.get(
  "/invalidations/:entityType/:entityId/explain",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const entityType = req.params.entityType as "commercialization_readiness" | "research_contribution" | "publication_candidate";
    if (!["commercialization_readiness", "research_contribution", "publication_candidate"].includes(entityType)) {
      res.status(400).json({ error: `Unknown entityType "${entityType}"` });
      return;
    }
    const explanation = await explainInvalidation(entityType, req.params.entityId as string);
    res.json(explanation);
  },
);

async function createNewVersion(
  req: Request,
  res: Response,
  analysisMode: "full_rebuild" | "changes_only" | "re_evaluate",
  auditAction: string,
  includeExcludedPaths: boolean,
): Promise<void> {
  const params = GetProjectParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [previous] = await db
    .select()
    .from(projectsTable)
    .where(eq(projectsTable.id, params.data.id));
  if (!previous) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const [source] = await db
    .select()
    .from(sourcesTable)
    .where(eq(sourcesTable.id, previous.sourceId));
  if (!source) {
    res.status(400).json({ error: "Source for this project no longer exists" });
    return;
  }

  if (analysisMode !== "re_evaluate" && source.rawDeletedAt) {
    res.status(409).json({
      error:
        "The raw archive for this source was deleted under ephemeral retention. " +
        "Re-upload the archive and start a new audit to run a full Re-Audit or " +
        "Analyze-Changes-Only pass, or use Re-Evaluate to rerun analysis on the " +
        "intelligence already retained from the previous version.",
    });
    return;
  }

  if (analysisMode === "changes_only" && previous.sourceHashAtAnalysis === source.sha256) {
    res.json({ ...previous, message: "No changes detected since the last analysis; nothing to re-run." });
    return;
  }

  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({
      id,
      sourceId: source.id,
      name: previous.name,
      rootProjectId: previous.rootProjectId ?? previous.id,
      versionNumber: previous.versionNumber + 1,
      previousVersionId: previous.id,
      analysisMode,
      retentionMode: source.retentionMode,
      includeExcludedPaths,
    })
    .returning();

  await recordAuditEvent({
    actorUserId: req.userId,
    action: auditAction,
    entityType: "project",
    entityId: project.id,
    metadata: { previousVersionId: previous.id, analysisMode },
  });

  await createJobRun({
    projectId: project.id,
    sourceId: source.id,
    initiatedBy: req.userId as string,
    analysisMode,
  });

  void runProjectAudit(project.id).catch((err) => {
    req.log.error({ err }, "project audit crashed");
  });

  res.status(201).json(project);
}

router.post(
  "/projects/:id/reaudit",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    await createNewVersion(
      req,
      res,
      "full_rebuild",
      "project.reaudit_started",
      Boolean(req.body?.includeExcludedPaths),
    );
  },
);

router.post(
  "/projects/:id/reevaluate",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    await createNewVersion(
      req,
      res,
      "re_evaluate",
      "project.reevaluate_started",
      Boolean(req.body?.includeExcludedPaths),
    );
  },
);

router.post(
  "/projects/:id/analyze-changes",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    await createNewVersion(
      req,
      res,
      "changes_only",
      "project.analyze_changes_started",
      Boolean(req.body?.includeExcludedPaths),
    );
  },
);

export default router;
