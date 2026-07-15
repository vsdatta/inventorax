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

async function pollToTerminal(request: import("@playwright/test").APIRequestContext, projectId: string) {
  let project: { status: string; [k: string]: unknown } = { status: "queued" };
  await expect
    .poll(
      async () => {
        const res = await apiAs(request, "test_founder", "get", `/api/projects/${projectId}`);
        project = await res.json();
        return project.status;
      },
      { message: `waiting for project ${projectId} audit to finish`, timeout: 60_000, intervals: [1000] },
    )
    .toMatch(/^(completed|failed)$/);
  return project;
}

// Milestone H3 (re-evaluate & version compare): Re-Evaluate creates a new
// project *version* against the same source rather than mutating the
// existing one (see createNewVersion() in routes/projects.ts) — versioning
// is the mechanism "comparing two versions of a project" is built on, since
// there is no separate diff endpoint. This test confirms the lineage
// fields (rootProjectId/versionNumber/previousVersionId) are set correctly
// end to end through real re-evaluate calls, which is what a version-
// comparison UI would read to render a diff.
test("re-evaluate produces a new, correctly-linked project version", async ({ request }) => {
  const zip = new AdmZip();
  zip.addFile("src/index.ts", Buffer.from("export const x = 1;\n"));
  zip.addFile("README.md", Buffer.from("# Version-compare fixture\n"));
  const zipBuffer = zip.toBuffer();
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");

  const uploadUrlRes = await apiAs(request, "test_founder", "post", "/api/storage/uploads/request-url", {
    name: "version-fixture.zip",
    size: zipBuffer.length,
    contentType: "application/zip",
  });
  const { uploadURL, objectPath } = await uploadUrlRes.json();
  const putRes = await request.put(uploadURL, {
    headers: { "Content-Type": "application/zip" },
    data: zipBuffer,
  });
  expect(putRes.ok()).toBe(true);

  const sourceRes = await apiAs(request, "test_founder", "post", "/api/sources", {
    filename: "version-fixture.zip",
    mimeType: "application/zip",
    sizeBytes: zipBuffer.length,
    sha256,
    objectPath,
    sourceType: "zip",
  });
  expect(sourceRes.status()).toBe(201);
  const source = await sourceRes.json();

  const v1Res = await apiAs(request, "test_founder", "post", "/api/projects", {
    sourceId: source.id,
    name: `E2E version compare ${newId("run")}`,
  });
  expect(v1Res.status()).toBe(201);
  const v1Created = await v1Res.json();
  expect(v1Created.versionNumber).toBe(1);
  expect(v1Created.rootProjectId).toBe(v1Created.id);
  const v1 = await pollToTerminal(request, v1Created.id);
  expect(v1.status).toBe("completed");

  const v2Res = await apiAs(request, "test_founder", "post", `/api/projects/${v1Created.id}/reevaluate`, {});
  expect(v2Res.status()).toBe(201);
  const v2Created = await v2Res.json();
  expect(v2Created.versionNumber).toBe(2);
  expect(v2Created.previousVersionId).toBe(v1Created.id);
  expect(v2Created.rootProjectId).toBe(v1Created.id);
  expect(v2Created.analysisMode).toBe("re_evaluate");
  const v2 = await pollToTerminal(request, v2Created.id);
  expect(v2.status).toBe("completed");

  // A version-comparison view can now resolve both versions from a single
  // root: the whole point of the lineage fields asserted above.
  const listRes = await apiAs(request, "test_founder", "get", "/api/projects");
  const allProjects: Array<{ id: string; rootProjectId: string | null }> = await listRes.json();
  const versions = allProjects.filter((p) => p.rootProjectId === v1Created.id);
  expect(versions.map((p) => p.id).sort()).toEqual([v1Created.id, v2Created.id].sort());

  // Cleanup — shared dev DB (see e2e/README.md).
  for (const projectId of [v1Created.id, v2Created.id]) {
    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.projectId, projectId));
    await db.delete(architectureComponentsTable).where(eq(architectureComponentsTable.projectId, projectId));
    await db.delete(projectBatchesTable).where(eq(projectBatchesTable.projectId, projectId));
  }
  await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.sourceId, source.id));
  const candidateRows = await db
    .select({ id: inventionCandidatesTable.id })
    .from(inventionCandidatesTable)
    .where(eq(inventionCandidatesTable.sourceId, source.id));
  for (const c of candidateRows) {
    await db.delete(inventionsTable).where(eq(inventionsTable.createdFromCandidateId, c.id));
  }
  await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.sourceId, source.id));
  await db.delete(projectsTable).where(eq(projectsTable.id, v2Created.id));
  await db.delete(projectsTable).where(eq(projectsTable.id, v1Created.id));
  await db.delete(extractionJobsTable).where(eq(extractionJobsTable.sourceId, source.id));
  await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
});
