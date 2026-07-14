import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq, or } from "drizzle-orm";
import { db, entityLinksTable } from "@workspace/db";
import {
  CreateEntityLinkBody,
  DeleteEntityLinkParams,
  UpdateEntityLinkParams,
  UpdateEntityLinkBody,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

// Every node type in the InventoraX knowledge-graph rule (projects,
// repositories, files, classes, functions, mechanisms, inventions, research
// contributions, books, patent families, publications, dissertation
// chapters, commercial products, sources) can be an edge endpoint here —
// this table is intentionally generic so the graph rule is satisfiable
// without a schema migration per node type.
router.get(
  "/entity-links",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { entityType, entityId } = req.query;
    let where;
    if (typeof entityType === "string" && typeof entityId === "string") {
      where = or(
        and(
          eq(entityLinksTable.sourceType, entityType),
          eq(entityLinksTable.sourceId, entityId),
        ),
        and(
          eq(entityLinksTable.targetType, entityType),
          eq(entityLinksTable.targetId, entityId),
        ),
      );
    }
    const rows = await db.select().from(entityLinksTable).where(where);
    res.json(rows);
  },
);

router.post(
  "/entity-links",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateEntityLinkBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const [link] = await db
      .insert(entityLinksTable)
      .values({
        id: newId("link"),
        createdBy: req.userId as string,
        ...parsed.data,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "entity_link.created",
      entityType: "entity_link",
      entityId: link.id,
      metadata: parsed.data,
    });

    res.status(201).json(link);
  },
);

router.patch(
  "/entity-links/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = UpdateEntityLinkParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdateEntityLinkBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [existing] = await db
      .select()
      .from(entityLinksTable)
      .where(eq(entityLinksTable.id, params.data.id));
    if (!existing) {
      res.status(404).json({ error: "Entity link not found" });
      return;
    }
    const [updated] = await db
      .update(entityLinksTable)
      .set({
        ...body.data,
        reviewedBy: body.data.reviewStatus ? (req.userId as string) : existing.reviewedBy,
        version: existing.version + 1,
      })
      .where(eq(entityLinksTable.id, existing.id))
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "entity_link.updated",
      entityType: "entity_link",
      entityId: updated.id,
      metadata: body.data,
    });

    res.json(updated);
  },
);

router.delete(
  "/entity-links/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = DeleteEntityLinkParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [deleted] = await db
      .delete(entityLinksTable)
      .where(eq(entityLinksTable.id, params.data.id))
      .returning();
    if (!deleted) {
      res.status(404).json({ error: "Entity link not found" });
      return;
    }

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "entity_link.deleted",
      entityType: "entity_link",
      entityId: deleted.id,
      metadata: deleted,
    });

    res.status(204).send();
  },
);

export default router;
