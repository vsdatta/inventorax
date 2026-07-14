import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, projectsTable, sourcesTable } from "@workspace/db";
import { CreateProjectBody, GetProjectParams } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { runProjectAudit } from "../lib/projectAudit";

const router: IRouter = Router();

router.get(
  "/projects",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db
      .select()
      .from(projectsTable)
      .orderBy(desc(projectsTable.createdAt));
    res.json(rows);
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

    const [project] = await db
      .insert(projectsTable)
      .values({ id: newId("proj"), sourceId: source.id, name: parsed.data.name })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "project.created",
      entityType: "project",
      entityId: project.id,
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
    res.json(project);
  },
);

export default router;
