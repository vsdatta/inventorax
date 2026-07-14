import { describe, expect, it, vi } from "vitest";
import AdmZip from "adm-zip";
import { eq, and } from "drizzle-orm";
import { db, sourcesTable, projectsTable, projectBatchesTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { uploadTestObject } from "./helpers";
import { createHash } from "node:crypto";
import * as zipCentralDirectory from "../src/lib/zipCentralDirectory";

// Regression coverage for large-project batch/resumable audits: a crash or
// restart mid-run must resume from the last completed checkpoint without
// re-fetching/re-hashing already-succeeded batches' content, and without
// duplicating or skipping any files.

vi.mock("../src/lib/zipCentralDirectory", async (importOriginal) => {
  const actual = await importOriginal<typeof zipCentralDirectory>();
  return { ...actual, extractZipEntryData: vi.fn(actual.extractZipEntryData) };
});

// A small batch size lets a handful of files span several checkpointed
// batches, keeping this test fast while still exercising the multi-batch
// resume path. Must be set before projectAudit (and its ingestionConfig
// import) is loaded.
process.env.INGEST_BATCH_SIZE = "5";

// Imported after the mock (and env override) so both take effect.
const { runProjectAudit } = await import("../src/lib/projectAudit");
const extractSpy = vi.mocked(zipCentralDirectory.extractZipEntryData);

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

describe("Large-project audits: batch checkpoint resume", () => {
  it(
    "resumes from the last checkpoint without re-fetching already-succeeded batches",
    async () => {
      // With INGEST_BATCH_SIZE=5 (set above), this spans several checkpointed batches.
      const zip = new AdmZip();
      const fileCount = 22;
      for (let i = 0; i < fileCount; i++) {
        zip.addFile(`src/file${i}.ts`, Buffer.from(`export const value${i} = ${i};\n`));
      }
      const source = await createZipSource(zip.toBuffer(), "resume-test.zip");

      const projectId = newId("proj");
      await db.insert(projectsTable).values({
        id: projectId,
        sourceId: source.id,
        name: "resume-test",
        rootProjectId: projectId,
        versionNumber: 1,
        retentionMode: "retained",
      });

      extractSpy.mockClear();
      await runProjectAudit(projectId);

      const [firstRun] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
      expect(firstRun.status).toBe("completed");
      expect(firstRun.fileCount).toBe(fileCount);
      const callsAfterFirstRun = extractSpy.mock.calls.length;
      expect(callsAfterFirstRun).toBe(fileCount); // every file is a non-skip .ts, so each is fetched once

      const batchesAfterFirstRun = await db
        .select()
        .from(projectBatchesTable)
        .where(
          and(
            eq(projectBatchesTable.projectId, projectId),
            eq(projectBatchesTable.phase, "HIGH_PRIORITY_EXTRACTION"),
          ),
        );
      expect(batchesAfterFirstRun.length).toBe(firstRun.totalBatches);
      expect(batchesAfterFirstRun.every((b) => b.status === "succeeded")).toBe(true);
      expect(batchesAfterFirstRun.every((b) => (b.results ?? []).length > 0)).toBe(true);

      // Simulate a crash right after the audit finished (or mid-run, from the
      // pipeline's point of view every batch checkpoint is equally durable):
      // the project row is put back into "running" as it would be on a
      // worker restart, but the checkpoint rows from before the crash are
      // left intact.
      await db
        .update(projectsTable)
        .set({ status: "running" })
        .where(eq(projectsTable.id, projectId));

      await runProjectAudit(projectId);

      const [resumedRun] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
      expect(resumedRun.status).toBe("completed");
      expect(resumedRun.fileCount).toBe(fileCount);

      // The resumed run must not have re-fetched a single already-checkpointed
      // file's content — this is the entire point of persisting per-batch
      // results instead of only the checkpoint's pass/fail status.
      expect(extractSpy.mock.calls.length).toBe(callsAfterFirstRun);

      // No duplicate checkpoint rows were created for any batch.
      const batchesAfterResume = await db
        .select()
        .from(projectBatchesTable)
        .where(
          and(
            eq(projectBatchesTable.projectId, projectId),
            eq(projectBatchesTable.phase, "HIGH_PRIORITY_EXTRACTION"),
          ),
        );
      expect(batchesAfterResume.length).toBe(batchesAfterFirstRun.length);

      // The final retained state still covers every file with a real hash —
      // nothing was lost or left unprocessed by skipping the checkpointed batches.
      const retained = resumedRun.retainedIntelligence as {
        inventory: Array<{ path: string; sha256?: string }>;
      };
      expect(retained.inventory.length).toBe(fileCount);
      expect(retained.inventory.every((f) => !!f.sha256)).toBe(true);
    },
    120_000,
  );

  it(
    "reprocesses a legacy 'succeeded' batch row that has no stored results instead of silently skipping it",
    async () => {
      const zip = new AdmZip();
      const fileCount = 22;
      for (let i = 0; i < fileCount; i++) {
        zip.addFile(`src/file${i}.ts`, Buffer.from(`export const value${i} = ${i};\n`));
      }
      const source = await createZipSource(zip.toBuffer(), "legacy-checkpoint-test.zip");

      const projectId = newId("proj");
      await db.insert(projectsTable).values({
        id: projectId,
        sourceId: source.id,
        name: "legacy-checkpoint-test",
        rootProjectId: projectId,
        versionNumber: 1,
        retentionMode: "retained",
      });

      // Simulate a checkpoint row written before per-item `results` existed:
      // marked "succeeded" but with no stored results at all.
      await db.insert(projectBatchesTable).values({
        id: newId("pbatch"),
        projectId,
        phase: "HIGH_PRIORITY_EXTRACTION",
        batchIndex: 0,
        status: "succeeded",
        itemStart: 0,
        itemEnd: 5,
        processedCount: 5,
        results: null,
        startedAt: new Date(),
        finishedAt: new Date(),
      });
      await db
        .update(projectsTable)
        .set({ status: "running", currentPhase: "HIGH_PRIORITY_EXTRACTION", totalBatches: 5 })
        .where(eq(projectsTable.id, projectId));

      await runProjectAudit(projectId);

      const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
      expect(project.status).toBe("completed");
      expect(project.fileCount).toBe(fileCount);

      // The legacy batch row was updated in place (reprocessed for real), not
      // duplicated, and every file — including the ones in that batch — ended
      // up with a real hash instead of being silently left unprocessed.
      const batches = await db
        .select()
        .from(projectBatchesTable)
        .where(
          and(
            eq(projectBatchesTable.projectId, projectId),
            eq(projectBatchesTable.phase, "HIGH_PRIORITY_EXTRACTION"),
          ),
        );
      expect(batches.filter((b) => b.batchIndex === 0).length).toBe(1);
      expect(batches.every((b) => b.status === "succeeded")).toBe(true);

      const retained = project.retainedIntelligence as {
        inventory: Array<{ path: string; sha256?: string }>;
      };
      expect(retained.inventory.length).toBe(fileCount);
      expect(retained.inventory.every((f) => !!f.sha256)).toBe(true);
    },
    120_000,
  );
});
