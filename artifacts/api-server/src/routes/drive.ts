import { createHash } from "node:crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import { eq, sql } from "drizzle-orm";
import { db, sourcesTable, extractionJobsTable } from "@workspace/db";
import { ImportDriveFileBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { runExtractionJob } from "../lib/extraction";
import {
  listDriveFiles,
  getDriveFileMetadata,
  downloadDriveFile,
} from "../lib/googleDrive";
import { objectStorageClient, ObjectStorageService } from "../lib/objectStorage";

const router: IRouter = Router();
const storageService = new ObjectStorageService();

function sourceTypeFromMimeType(mimeType: string): string {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.includes("word")) return "docx";
  if (mimeType === "text/csv") return "csv";
  if (mimeType === "text/markdown") return "markdown";
  if (mimeType === "application/json") return "json";
  if (mimeType === "application/zip" || mimeType === "application/x-zip-compressed")
    return "zip";
  if (mimeType.startsWith("text/")) return "txt";
  return "other";
}

// GET /drive/files — list files the drive.file grant currently exposes, and
// flag which ones are already imported so the vault doesn't get duplicates.
router.get(
  "/drive/files",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const files = await listDriveFiles();
    const imported = await db
      .select({ fileId: sql<string>`${sourcesTable.driveMetadata}->>'fileId'` })
      .from(sourcesTable)
      .where(sql`${sourcesTable.driveMetadata}->>'fileId' is not null`);
    const importedIds = new Set(imported.map((row) => row.fileId));

    res.json(
      files.map((file) => ({
        ...file,
        alreadyImported: importedIds.has(file.id),
      })),
    );
  },
);

// POST /drive/import — pull a specific Drive file's bytes into object
// storage and register it as a source with a full provenance receipt
// (file id, checksum from Drive, revision timestamp, sync time).
router.post(
  "/drive/import",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = ImportDriveFileBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    let metadata;
    try {
      metadata = await getDriveFileMetadata(parsed.data.fileId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(404).json({ error: `Drive file not accessible: ${message}` });
      return;
    }

    const bytes = await downloadDriveFile(parsed.data.fileId);
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    const uploadURL = await storageService.getObjectEntityUploadURL();
    const putResponse = await fetch(uploadURL, {
      method: "PUT",
      headers: { "Content-Type": metadata.mimeType || "application/octet-stream" },
      body: bytes,
    });
    if (!putResponse.ok) {
      res.status(502).json({ error: "Failed to persist Drive file to object storage" });
      return;
    }
    const objectPath = storageService.normalizeObjectEntityPath(
      new URL(uploadURL).pathname,
    );

    const syncedAt = new Date().toISOString();
    const [source] = await db
      .insert(sourcesTable)
      .values({
        id: newId("src"),
        uploadedBy: req.userId as string,
        filename: metadata.name,
        mimeType: metadata.mimeType || "application/octet-stream",
        sizeBytes: bytes.byteLength,
        sha256,
        objectPath,
        sourceType: sourceTypeFromMimeType(metadata.mimeType || ""),
        origin: "google_drive",
        driveMetadata: {
          provider: "google_drive",
          fileId: metadata.id,
          webViewLink: metadata.webViewLink ?? null,
          md5Checksum: metadata.md5Checksum ?? null,
          modifiedTime: metadata.modifiedTime ?? null,
          syncedAt,
        },
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "drive.synced",
      entityType: "source",
      entityId: source.id,
      metadata: { fileId: metadata.id, filename: metadata.name, syncedAt },
    });

    const [job] = await db
      .insert(extractionJobsTable)
      .values({ id: newId("job"), sourceId: source.id })
      .returning();

    void runExtractionJob(job.id).catch((err) => {
      req.log.error({ err }, "extraction job crashed");
    });

    res.status(201).json(source);
  },
);

export default router;
