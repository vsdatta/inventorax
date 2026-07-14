import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable, projectBatchesTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { uploadTestObject } from "./helpers";

// Large-scale ingestion coverage: file *count* alone is never a rejection
// reason, and batched extraction spans and checkpoints many batches. A
// tiny INGEST_MAX_SINGLE_FILE_BYTES override (set before the dynamic
// import below, so ingestionConfig picks it up at module-load time) puts
// every fixture entry on the size-based content-skip path — metadata-only,
// no real per-entry fetch — which keeps tens of thousands of synthetic
// entries cheap without relying on the default exclude-list (node_modules
// etc. are dropped from the inventory entirely now, so they can't be used
// as a "cheap to process" stand-in the way they used to be).
// envInt() falls back to the default for a non-positive value, so this
// must be a small *positive* number; fixture files below use 2-byte
// content so they exceed it and land on the size-based content-skip path.
process.env.INGEST_MAX_SINGLE_FILE_BYTES = "1";

const { runProjectAudit } = await import("../src/lib/projectAudit");

async function createZipSource(zipBuffer: Buffer, filename: string) {
  const objectPath = await uploadTestObject(zipBuffer, "application/zip");
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename,
      mimeType: "application/zip",
      sizeBytes: zipBuffer.length,
      sha256,
      objectPath,
      sourceType: "zip",
      retentionMode: "retained",
    })
    .returning();
  return source;
}

async function auditFor(source: { id: string }) {
  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({ id, sourceId: source.id, name: `test-${source.id}`, rootProjectId: id, retentionMode: "retained" })
    .returning();
  await runProjectAudit(project.id);
  const [refreshed] = await db.select().from(projectsTable).where(eq(projectsTable.id, project.id));
  return refreshed;
}

describe("scalable ingestion: no hard file-count cap", () => {
  it(
    "processes an archive with far more than 20,000 entries without rejecting on count alone",
    async () => {
      const zip = new AdmZip();
      const total = 21_000;
      for (let i = 0; i < total; i++) {
        zip.addFile(`generated/pkg/file${i}.txt`, Buffer.from("xy"));
      }
      const source = await createZipSource(zip.toBuffer(), "huge.zip");
      const project = await auditFor(source);

      expect(project.status).not.toBe("failed");
      expect(project.fileCount).toBe(total);
      expect(project.rejectionReason).toBeNull();
    },
    120_000,
  );

  it(
    "creates checkpointed batch rows covering the whole archive",
    async () => {
      const zip = new AdmZip();
      for (let i = 0; i < 450; i++) {
        zip.addFile(`generated/pkg/file${i}.txt`, Buffer.from("xy"));
      }
      const source = await createZipSource(zip.toBuffer(), "batched.zip");
      const project = await auditFor(source);

      expect(project.status).toBe("completed");
      expect(project.totalBatches).toBeGreaterThan(1);
      expect(project.completedBatches).toBe(project.totalBatches);

      const batches = await db
        .select()
        .from(projectBatchesTable)
        .where(eq(projectBatchesTable.projectId, project.id));
      expect(batches.length).toBe(project.totalBatches);
      expect(batches.every((b) => b.status === "succeeded")).toBe(true);
    },
    60_000,
  );
});
