import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import AdmZip from "adm-zip";
import {
  db,
  sourcesTable,
  projectsTable,
  projectBatchesTable,
  codeSymbolsTable,
  architectureComponentsTable,
  evidenceItemsTable,
  inventionCandidatesTable,
  inventionsTable,
  extractionJobsTable,
} from "@workspace/db";
import { apiAs, newId } from "./helpers";

// Milestone H3 (large-project upload): the audit pipeline checkpoints
// extraction into batches once a project exceeds INGEST_BATCH_SIZE (default
// 200 files — see lib/ingestionConfig.ts). This test uploads a zip just
// over that threshold and confirms the project completes and is actually
// recorded as multiple batches, not just that a big zip "works".
const FILE_COUNT = 205;

test("large project upload is audited in checkpointed batches", async ({ request }) => {
  // Two checkpointed batches means two real AI code-intelligence calls
  // (see extractCodeSymbols in projectAudit.ts) plus extraction overhead
  // for 205 files — comfortably slower than a single-batch audit.
  test.setTimeout(240_000);
  const zip = new AdmZip();
  for (let i = 0; i < FILE_COUNT; i++) {
    zip.addFile(`src/module${i}.ts`, Buffer.from(`export const value${i} = ${i};\n`));
  }
  const zipBuffer = zip.toBuffer();
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");

  const uploadUrlRes = await apiAs(request, "test_founder", "post", "/api/storage/uploads/request-url", {
    name: "large-fixture.zip",
    size: zipBuffer.length,
    contentType: "application/zip",
  });
  expect(uploadUrlRes.status()).toBe(200);
  const { uploadURL, objectPath } = await uploadUrlRes.json();

  const putRes = await request.put(uploadURL, {
    headers: { "Content-Type": "application/zip" },
    data: zipBuffer,
  });
  expect(putRes.ok()).toBe(true);

  const sourceRes = await apiAs(request, "test_founder", "post", "/api/sources", {
    filename: "large-fixture.zip",
    mimeType: "application/zip",
    sizeBytes: zipBuffer.length,
    sha256,
    objectPath,
    sourceType: "zip",
  });
  expect(sourceRes.status()).toBe(201);
  const source = await sourceRes.json();

  const projectRes = await apiAs(request, "test_founder", "post", "/api/projects", {
    sourceId: source.id,
    name: `E2E large upload ${newId("run")}`,
  });
  expect(projectRes.status()).toBe(201);
  const created = await projectRes.json();

  let project = created;
  await expect
    .poll(
      async () => {
        const res = await apiAs(request, "test_founder", "get", `/api/projects/${created.id}`);
        project = await res.json();
        return project.status;
      },
      { message: "waiting for large-project audit to finish", timeout: 220_000, intervals: [1500] },
    )
    .toMatch(/^(completed|failed)$/);

  expect(project.status).toBe("completed");
  expect(project.fileCount).toBe(FILE_COUNT);

  const batchesRes = await apiAs(request, "test_founder", "get", `/api/projects/${created.id}/batches`);
  expect(batchesRes.status()).toBe(200);
  const batches = await batchesRes.json();
  // 205 files at a batch size of 200 must land in at least 2 checkpointed batches.
  expect(batches.length).toBeGreaterThan(1);

  // Cleanup — this suite runs against the shared dev DB (see e2e/README.md).
  await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.sourceId, source.id));
  const candidateRows = await db
    .select({ id: inventionCandidatesTable.id })
    .from(inventionCandidatesTable)
    .where(eq(inventionCandidatesTable.sourceId, source.id));
  for (const c of candidateRows) {
    await db.delete(inventionsTable).where(eq(inventionsTable.createdFromCandidateId, c.id));
  }
  await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.sourceId, source.id));
  await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.projectId, created.id));
  await db.delete(architectureComponentsTable).where(eq(architectureComponentsTable.projectId, created.id));
  await db.delete(projectBatchesTable).where(eq(projectBatchesTable.projectId, created.id));
  await db.delete(projectsTable).where(eq(projectsTable.id, created.id));
  await db.delete(extractionJobsTable).where(eq(extractionJobsTable.sourceId, source.id));
  await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
});
