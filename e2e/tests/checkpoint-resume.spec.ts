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
  jobRunsTable,
  jobCheckpointsTable,
  evidenceItemsTable,
  inventionCandidatesTable,
  inventionsTable,
  extractionJobsTable,
} from "@workspace/db";
import { apiAs, newId } from "./helpers";

// Granular checkpoint & resume hardening: pause a real in-flight audit,
// confirm it actually reaches PAUSED with checkpointed work recorded, then
// resume and confirm the resumed run reuses those checkpoints (skips
// re-doing the AI-call units already recorded) rather than starting over.
test("pause mid-audit, then resume reuses already-succeeded checkpoints instead of redoing them", async ({ request }) => {
  test.setTimeout(240_000);

  // A handful of files is enough to produce real MECHANISM_EXTRACTION /
  // INVENTION_COMPARISON checkpointed units (each involving a real AI
  // call) without the pipeline taking so long that pause+resume can't
  // both complete within the suite's timeout (a 200+ file fixture, as in
  // large-upload.spec.ts, is for exercising project_batches, not this).
  const FILE_COUNT = 4;
  const zip = new AdmZip();
  for (let i = 0; i < FILE_COUNT; i++) {
    zip.addFile(`src/module${i}.ts`, Buffer.from(`export const value${i} = ${i};\n`));
  }
  const zipBuffer = zip.toBuffer();
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");

  const uploadUrlRes = await apiAs(request, "test_founder", "post", "/api/storage/uploads/request-url", {
    name: "checkpoint-resume-fixture.zip",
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
    filename: "checkpoint-resume-fixture.zip",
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
    name: `E2E checkpoint resume ${newId("run")}`,
  });
  expect(projectRes.status()).toBe(201);
  const created = await projectRes.json();

  // Find the job_run the create-project route just started.
  let jobRunId = "";
  await expect
    .poll(
      async () => {
        const res = await apiAs(request, "test_founder", "get", `/api/job-runs?projectId=${created.id}`);
        const runs = await res.json();
        jobRunId = runs[0]?.id ?? "";
        return jobRunId;
      },
      { message: "waiting for the job run to be created", timeout: 15_000, intervals: [500] },
    )
    .not.toBe("");

  // Wait until the run has actually reached a phase that records granular
  // job_checkpoints units (MECHANISM_EXTRACTION onward — HIGH_PRIORITY_
  // EXTRACTION checkpoints into project_batches, a separate mechanism)
  // before requesting the pause, so there is real checkpointed work to
  // reuse once we resume.
  const CHECKPOINTED_PHASES = new Set(["MECHANISM_EXTRACTION", "INVENTION_COMPARISON", "REPORT_GENERATION", "CLEANUP", "COMPLETE"]);
  let reachedCheckpointedPhase = false;
  await expect
    .poll(
      async () => {
        const res = await apiAs(request, "test_founder", "get", `/api/job-runs/${jobRunId}`);
        const run = await res.json();
        if (run.status !== "RUNNING" && run.status !== "QUEUED") return true; // finished or paused already
        reachedCheckpointedPhase = CHECKPOINTED_PHASES.has(run.currentPhase);
        return reachedCheckpointedPhase;
      },
      { message: "waiting for the audit to reach a checkpointed phase", timeout: 220_000, intervals: [500] },
    )
    .toBe(true);

  const pauseRes = await apiAs(request, "test_founder", "post", `/api/job-runs/${jobRunId}/pause`);
  expect(pauseRes.status()).toBe(200);

  let pausedProject: { status: string; [k: string]: unknown } = { status: "queued" };
  await expect
    .poll(
      async () => {
        const res = await apiAs(request, "test_founder", "get", `/api/projects/${created.id}`);
        pausedProject = await res.json();
        return pausedProject.status;
      },
      { message: "waiting for the project to actually pause (or finish first)", timeout: 220_000, intervals: [1000] },
    )
    .toMatch(/^(paused|completed)$/);

  // If the tiny/fast pipeline finished before the pause landed, the resume
  // machinery isn't exercisable — skip rather than fail on an environment
  // timing fluke unrelated to the checkpoint/resume feature itself.
  test.skip(pausedProject.status === "completed", "audit completed before the pause request landed");

  const checkpointsBeforeResume = await apiAs(request, "test_founder", "get", `/api/job-runs/${jobRunId}/checkpoints`);
  expect(checkpointsBeforeResume.status()).toBe(200);
  const beforeRows: Array<{ status: string }> = await checkpointsBeforeResume.json();
  const succeededBefore = beforeRows.filter((r) => r.status === "SUCCEEDED");
  expect(succeededBefore.length).toBeGreaterThan(0); // real checkpointed progress was made before pausing

  const resumeRes = await apiAs(request, "test_founder", "post", `/api/job-runs/${jobRunId}/resume`);
  expect(resumeRes.status()).toBe(201);
  const resumed = await resumeRes.json();
  expect(resumed.resumedFromJobRunId).toBe(jobRunId);
  // The whole point of granular resume: the new run must actually report
  // reusing the units the paused run already succeeded on.
  expect(resumed.checkpointMetrics.unitsReused).toBeGreaterThan(0);
  expect(resumed.checkpointMetrics.unitsReused).toBe(succeededBefore.length);

  let project = pausedProject;
  await expect
    .poll(
      async () => {
        const res = await apiAs(request, "test_founder", "get", `/api/projects/${created.id}`);
        project = await res.json();
        return project.status;
      },
      { message: "waiting for the resumed audit to finish", timeout: 220_000, intervals: [1500] },
    )
    .toMatch(/^(completed|failed)$/);
  expect(project.status).toBe("completed");

  // The reused units must show up under the NEW job run's checkpoint
  // ledger too (carried forward), not just the old one.
  const checkpointsAfter = await apiAs(request, "test_founder", "get", `/api/job-runs/${resumed.id}/checkpoints`);
  const afterRows: Array<{ status: string; unitKey: string }> = await checkpointsAfter.json();
  const carriedKeys = new Set(succeededBefore.map((r: { status: string; unitKey?: string }) => (r as { unitKey: string }).unitKey));
  const afterKeys = new Set(afterRows.filter((r) => r.status === "SUCCEEDED").map((r) => r.unitKey));
  for (const key of carriedKeys) {
    expect(afterKeys.has(key)).toBe(true);
  }

  // Cleanup — shared dev DB (see e2e/README.md).
  await db.delete(jobCheckpointsTable).where(eq(jobCheckpointsTable.projectId, created.id));
  await db.delete(jobRunsTable).where(eq(jobRunsTable.projectId, created.id));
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
