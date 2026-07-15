import { Router, type IRouter, type Request, type Response } from "express";
import { db, exportsTable } from "@workspace/db";
import { GenerateDocxExportBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { generateDocxReport, getDocxReportCounts, getDocxScopeOptions } from "../lib/docxGenerators";
import { eq } from "drizzle-orm";

const router: IRouter = Router();

router.get(
  "/docx-report-counts",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const counts = await getDocxReportCounts();
    res.json(counts);
  },
);

router.get(
  "/docx-scope-options/:reportType",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const options = await getDocxScopeOptions(String(req.params.reportType));
    if (!options) {
      res.status(400).json({ error: "Unsupported or unscopable report type" });
      return;
    }
    res.json(options);
  },
);

router.post(
  "/exports/docx",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = GenerateDocxExportBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const [exportRow] = await db
      .insert(exportsTable)
      .values({
        id: newId("exp"),
        requestedBy: req.userId as string,
        exportType: "docx",
        scope: parsed.data.reportType,
        scopeId: parsed.data.scopeId ?? null,
        status: "running",
      })
      .returning();

    try {
      const { objectPath, note } = await generateDocxReport({
        reportType: parsed.data.reportType,
        scopeId: parsed.data.scopeId,
      });
      const [updated] = await db
        .update(exportsTable)
        .set({ status: "completed", objectPath, note: note ?? null })
        .where(eq(exportsTable.id, exportRow.id))
        .returning();

      await recordAuditEvent({
        actorUserId: req.userId,
        action: "docx_export.completed",
        entityType: "export",
        entityId: exportRow.id,
        metadata: { reportType: parsed.data.reportType, ...(note ? { note } : {}) },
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

export default router;
