import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { eq } from "drizzle-orm";
import {
  db,
  sourcesTable,
  projectsTable,
  jobRunsTable,
  jobCheckpointsTable,
  evidenceItemsTable,
  inventionCandidatesTable,
  inventionsTable,
  extractionJobsTable,
  codeSymbolsTable,
  architectureComponentsTable,
  projectBatchesTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { runProjectAudit } from "../src/lib/projectAudit";
import { createJobRun, requestPause, createResumeJobRun } from "../src/lib/jobRunControl";
import { listCheckpointsForJobRun } from "../src/lib/jobCheckpoints";
import { ObjectStorageService } from "../src/lib/objectStorage";

const objectStorageService = new ObjectStorageService();

// A DB-only fixture with a fake objectPath fails fast (ObjectNotFoundError)
// the moment the pipeline needs the raw archive — see "Fake fixture
// sources fail fast in background pipelines" memory. This script needs a
// real end-to-end run, so it uploads through the real presigned-URL flow
// exactly like the app does, instead of hand-inserting a source row.
async function seedZipSource(fileCount: number) {
  const zip = new AdmZip();
  for (let i = 0; i < fileCount; i++) zip.addFile(`src/module${i}.ts`, Buffer.from(`export const value${i} = ${i};\n`));
  const buf = zip.toBuffer();
  const sha256 = createHash("sha256").update(buf).digest("hex");

  const uploadURL = await objectStorageService.getObjectEntityUploadURL();
  const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);
  const putRes = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": "application/zip" }, body: buf });
  if (!putRes.ok) throw new Error(`upload PUT failed: ${putRes.status}`);

  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_founder",
      origin: "upload",
      filename: "perf.zip",
      mimeType: "application/zip",
      sizeBytes: buf.length,
      sha256,
      objectPath,
      sourceType: "zip",
      retentionMode: "retained",
      status: "ready",
    })
    .returning();
  return source;
}

async function main() {
  const source = await seedZipSource(4);
  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({ id, sourceId: source.id, name: "Perf fixture", rootProjectId: id, versionNumber: 1, retentionMode: "retained" })
    .returning();
  const jobRun = await createJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", analysisMode: "full_rebuild" });

  const fullStart = Date.now();
  await runProjectAudit(project.id);
  const fullDurationMs = Date.now() - fullStart;

  const fullCheckpoints = await listCheckpointsForJobRun(jobRun.id);
  const succeededUnits = fullCheckpoints.filter((c) => c.status === "SUCCEEDED");

  await requestPause(jobRun.id);
  await db.update(jobRunsTable).set({ status: "PAUSED" }).where(eq(jobRunsTable.id, jobRun.id));

  const resumeStart = Date.now();
  const [pausedRow] = await db.select().from(jobRunsTable).where(eq(jobRunsTable.id, jobRun.id));
  const { jobRun: resumedRun, metrics } = await createResumeJobRun(pausedRow);
  await db.update(projectsTable).set({ status: "running" }).where(eq(projectsTable.id, project.id));
  await runProjectAudit(project.id);
  const resumeDurationMs = Date.now() - resumeStart;

  const resumedCheckpoints = await listCheckpointsForJobRun(resumedRun.id);
  const resumedSucceeded = resumedCheckpoints.filter((c) => c.status === "SUCCEEDED");

  console.log(
    JSON.stringify(
      {
        fullDurationMs,
        resumeDurationMs,
        totalUnitsInFullRun: fullCheckpoints.length,
        succeededUnitsInFullRun: succeededUnits.length,
        unitsReusedOnResume: metrics.unitsReused,
        aiCallsAvoidedOnResume: metrics.aiCallsAvoided,
        unitsPendingOrFailedOnResume: metrics.unitsPendingOrFailed,
        resumedRunFinalSucceededCount: resumedSucceeded.length,
        speedupRatio: fullDurationMs > 0 ? Number((fullDurationMs / Math.max(resumeDurationMs, 1)).toFixed(2)) : null,
      },
      null,
      2,
    ),
  );

  await db.delete(jobCheckpointsTable).where(eq(jobCheckpointsTable.projectId, project.id));
  await db.delete(jobRunsTable).where(eq(jobRunsTable.projectId, project.id));
  await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.sourceId, source.id));
  const candidateRows = await db
    .select({ id: inventionCandidatesTable.id })
    .from(inventionCandidatesTable)
    .where(eq(inventionCandidatesTable.sourceId, source.id));
  for (const c of candidateRows) {
    await db.delete(inventionsTable).where(eq(inventionsTable.createdFromCandidateId, c.id));
  }
  await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.sourceId, source.id));
  await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.projectId, project.id));
  await db.delete(architectureComponentsTable).where(eq(architectureComponentsTable.projectId, project.id));
  await db.delete(projectBatchesTable).where(eq(projectBatchesTable.projectId, project.id));
  await db.delete(projectsTable).where(eq(projectsTable.id, project.id));
  await db.delete(extractionJobsTable).where(eq(extractionJobsTable.sourceId, source.id));
  await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
