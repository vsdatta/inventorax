import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import { db, exportsTable } from "@workspace/db";
import { CreateExportBody, GetExportParams } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { generateExport } from "../lib/exportGenerators";

const router: IRouter = Router();

router.get(
  "/exports",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db
      .select()
      .from(exportsTable)
      .orderBy(desc(exportsTable.createdAt));
    res.json(rows);
  },
);

router.post(
  "/exports",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateExportBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const [exportRow] = await db
      .insert(exportsTable)
      .values({
        id: newId("exp"),
        requestedBy: req.userId as string,
        exportType: parsed.data.exportType,
        scope: parsed.data.scope,
        scopeId: parsed.data.scopeId ?? null,
        status: "running",
      })
      .returning();

    try {
      const { objectPath, note } = await generateExport({
        exportType: parsed.data.exportType,
        scope: parsed.data.scope,
        scopeId: parsed.data.scopeId,
      });
      const [updated] = await db
        .update(exportsTable)
        .set({ status: "completed", objectPath, note: note ?? null })
        .where(eq(exportsTable.id, exportRow.id))
        .returning();

      await recordAuditEvent({
        actorUserId: req.userId,
        action: "export.completed",
        entityType: "export",
        entityId: exportRow.id,
      });

      res.status(201).json(updated);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const [updated] = await db
        .update(exportsTable)
        .set({ status: "failed", error: message })
        .where(eq(exportsTable.id, exportRow.id))
        .returning();
      res.status(201).json(updated);
    }
  },
);

router.get(
  "/exports/:id",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetExportParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [exportRow] = await db
      .select()
      .from(exportsTable)
      .where(eq(exportsTable.id, params.data.id));
    if (!exportRow) {
      res.status(404).json({ error: "Export not found" });
      return;
    }
    res.json(exportRow);
  },
);

export default router;
