import { Router, type IRouter, type Request, type Response } from "express";
import { db, exportsTable } from "@workspace/db";
import { GenerateDocxExportBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { generateDocxReport, getDocxReportCounts, getDocxScopeOptions } from "../lib/docxGenerators";
import { eq } from "drizzle-orm";
import { withCheckpoint } from "../lib/jobCheckpoints";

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
      // REPORT_GENERATION checkpoint: a previously-generated, still-valid
      // (matching `getDocxReportCounts()` snapshot) report for this exact
      // reportType+scopeId is reused from object storage instead of always
      // regenerating — the report pipeline's checkpointed unit boundary,
      // since there is no automatic in-audit-pipeline report step to
      // instrument (see docs/GRANULAR_CHECKPOINT_AUDIT.md §1/§2.7). Not
      // tied to any job_run — exports are triggered independently of the
      // audit pipeline — so jobRunId/projectId are both null here.
      const reportCounts = await getDocxReportCounts();
      const { result, reused } = await withCheckpoint(
        {
          jobRunId: null,
          projectId: null,
          phase: "REPORT_GENERATION",
          unitType: "report",
          unitKey: `${parsed.data.reportType}:${parsed.data.scopeId ?? "ALL"}`,
          analysisVersion: "docx-export",
        },
        { reportType: parsed.data.reportType, scopeId: parsed.data.scopeId ?? null, reportCounts },
        async () => {
          const generated = await generateDocxReport({
            reportType: parsed.data.reportType,
            scopeId: parsed.data.scopeId,
          });
          return { result: generated, outputReference: generated.objectPath };
        },
      );
      const { objectPath, note } = result;
      const [updated] = await db
        .update(exportsTable)
        .set({ status: "completed", objectPath, note: note ?? (reused ? "Reused a previously-generated report (no changes detected)" : null) })
        .where(eq(exportsTable.id, exportRow.id))
        .returning();

      await recordAuditEvent({
        actorUserId: req.userId,
        action: "docx_export.completed",
        entityType: "export",
        entityId: exportRow.id,
        metadata: { reportType: parsed.data.reportType, reused, ...(note ? { note } : {}) },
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
