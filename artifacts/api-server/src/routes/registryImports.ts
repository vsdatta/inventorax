import { Router, type IRouter, type Request, type Response } from "express";
import { desc, eq } from "drizzle-orm";
import {
  db,
  portfoliosTable,
  inventionCandidatesTable,
  registryImportBatchesTable,
} from "@workspace/db";
import { ImportPortfolioRegistryBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { newId } from "../lib/ids";
import { ObjectStorageService } from "../lib/objectStorage";
import { parseCsvRecords } from "../lib/csv";
import { recordAuditEvent } from "../lib/audit";
import { recordTimelineEvent } from "../lib/timeline";

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();

// Any of these header spellings is accepted for the "declared registry id"
// column, since portfolio owners export from different spreadsheet tools.
const ORIGINAL_ID_HEADERS = ["originalId", "original_id", "id", "invId", "inv_id"];
const TITLE_HEADERS = ["title", "name"];
const MECHANISM_HEADERS = ["mechanism", "description", "summary"];
const SOURCE_DOC_HEADERS = ["sourceDocument", "source_document", "sourceDoc", "source"];
const STATUS_HEADERS = ["status"];

function pickField(record: Record<string, string>, headers: string[]): string {
  for (const h of headers) {
    if (record[h]) return record[h]!.trim();
  }
  return "";
}

/**
 * Parses and validates a registry CSV/spreadsheet upload for a declared
 * portfolio and inserts each valid row as an `invention_candidates` row
 * (origin=registry_import) — never as an `inventions` row. Promotion to a
 * real invention only ever happens later, through the existing founder-
 * gated POST /candidates/:id/review endpoint (see routes/candidates.ts) —
 * this endpoint does not create or mutate inventions itself.
 *
 * Malformed rows (missing a declared id or title) are reported by row
 * number and reason in both the response and the persisted import-batch
 * row; they are never silently dropped, and a bad row never blocks the
 * valid rows around it from landing.
 */
router.post(
  "/portfolios/:id/registry-import",
  requireAuth,
  requireRole(["CONTRIBUTOR", "RESEARCH_REVIEWER", "ADMIN"]),
  async (req: Request, res: Response): Promise<void> => {
    const portfolioId = req.params.id as string;
    const body = ImportPortfolioRegistryBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }

    const [portfolio] = await db
      .select()
      .from(portfoliosTable)
      .where(eq(portfoliosTable.id, portfolioId));
    if (!portfolio) {
      res.status(404).json({ error: "Portfolio not found" });
      return;
    }

    const { objectPath, filename } = body.data;

    let text: string;
    try {
      const file = await objectStorageService.getObjectEntityFile(objectPath);
      const [buffer] = await file.download();
      text = buffer.toString("utf-8");
    } catch (error) {
      res.status(400).json({
        error: `Could not read uploaded file at ${objectPath}: ${error instanceof Error ? error.message : "unknown error"}`,
      });
      return;
    }

    const { records } = parseCsvRecords(text);
    if (records.length === 0) {
      res.status(400).json({ error: "CSV has no data rows (needs a header row plus at least one row)" });
      return;
    }

    const importBatchId = newId("ribatch");
    const errors: string[] = [];
    const imported: (typeof inventionCandidatesTable.$inferSelect)[] = [];

    for (let i = 0; i < records.length; i++) {
      const rowNum = i + 2; // +1 for 0-index, +1 for the header row
      const record = records[i]!;
      const originalId = pickField(record, ORIGINAL_ID_HEADERS);
      const title = pickField(record, TITLE_HEADERS);
      const mechanism = pickField(record, MECHANISM_HEADERS);
      const sourceDocument = pickField(record, SOURCE_DOC_HEADERS) || filename;
      const declaredStatus = pickField(record, STATUS_HEADERS);

      const rowErrors: string[] = [];
      if (!originalId) rowErrors.push("missing declared registry id");
      if (!title) rowErrors.push("missing title");

      if (rowErrors.length > 0) {
        errors.push(`row ${rowNum}: ${rowErrors.join("; ")}`);
        continue;
      }

      const [row] = await db
        .insert(inventionCandidatesTable)
        .values({
          id: newId("cand"),
          title,
          description: mechanism || `Imported registry row ${originalId} (no mechanism/description column provided)`,
          rationale: declaredStatus ? `Registry import — declared status: ${declaredStatus}` : "Registry import",
          status: "pending",
          origin: "registry_import",
          portfolioId,
          originalId,
          sourceDocument,
          importBatchId,
        })
        .returning();
      if (row) imported.push(row);
    }

    const [batch] = await db
      .insert(registryImportBatchesTable)
      .values({
        id: importBatchId,
        portfolioId,
        filename,
        uploadedBy: req.userId as string,
        totalRows: records.length,
        importedCount: imported.length,
        failedCount: errors.length,
        errors,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "portfolio.registry_import",
      entityType: "portfolio",
      entityId: portfolioId,
      metadata: { filename, totalRows: records.length, importedCount: imported.length, failedCount: errors.length },
    });
    await recordTimelineEvent({
      eventType: "source_ingested",
      relatedEntityType: "portfolio",
      relatedEntityId: portfolioId,
      createdBy: req.userId as string,
      notes: `Registry import for "${portfolio.name}": ${imported.length} row(s) landed as review candidates, ${errors.length} row(s) failed validation`,
    });

    res.json({ batch, imported, errors });
  },
);

router.get(
  "/portfolios/:id/registry-import-batches",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const portfolioId = req.params.id as string;
    const batches = await db
      .select()
      .from(registryImportBatchesTable)
      .where(eq(registryImportBatchesTable.portfolioId, portfolioId))
      .orderBy(desc(registryImportBatchesTable.createdAt));
    res.json(batches);
  },
);

export default router;
