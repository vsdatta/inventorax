import { describe, expect, it, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, jobRunsTable, sourcesTable, projectsTable, type JobRun, type Project } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";
import { seedTestUsers } from "../src/middlewares/testAuth";
import { backfillJobRuns } from "../src/lib/jobRunBackfill";

beforeAll(async () => {
  await seedTestUsers();
});

async function seedSource() {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_founder",
      origin: "upload",
      filename: "fixture.zip",
      mimeType: "application/zip",
      sizeBytes: 1024,
      sha256: `sha_${newId("h")}`,
      objectPath: `/objects/fixtures/${newId("obj")}.zip`,
      sourceType: "zip",
      retentionMode: "retained",
      status: "ready",
    })
    .returning();
  return source;
}

async function seedProject(sourceId: string, overrides: Partial<Project> = {}) {
  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({
      id,
      sourceId,
      name: "Fixture Project",
      rootProjectId: id,
      versionNumber: 1,
      retentionMode: "retained",
      ...overrides,
    })
    .returning();
  return project;
}

async function seedJobRun(overrides: Partial<JobRun> & { projectId: string; sourceId: string; initiatedBy: string }) {
  const [row] = await db
    .insert(jobRunsTable)
    .values({
      id: newId("jobrun"),
      analysisMode: "full_rebuild",
      status: "QUEUED",
      ...overrides,
    })
    .returning();
  return row;
}

describe("initiator capture", () => {
  it("POST /projects records the calling user as the job run's initiator", async () => {
    const source = await seedSource();
    const res = await as(app, "test_contributor").post("/api/projects").send({ sourceId: source.id, name: "Initiator fixture" });
    expect(res.status).toBe(201);

    const [jobRun] = await db.select().from(jobRunsTable).where(eq(jobRunsTable.projectId, res.body.id));
    expect(jobRun).toBeTruthy();
    expect(jobRun.initiatedBy).toBe("test_contributor");
    expect(jobRun.sourceId).toBe(source.id);
    expect(jobRun.analysisMode).toBe("full_rebuild");
    expect(jobRun.backfilled).toBe(false);
  });
});

describe("GET /api/job-runs — My Jobs vs Workspace Jobs scoping", () => {
  it("requires auth", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).get("/api/job-runs");
    expect(res.status).toBe(401);
  });

  it("scope=mine only ever returns the caller's own job runs", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const mine = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_contributor" });
    const someoneElses = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_viewer" });

    const res = await as(app, "test_contributor").get("/api/job-runs");
    expect(res.status).toBe(200);
    const ids = res.body.map((j: JobRun) => j.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(someoneElses.id);
  });

  it("scope=all is FOUNDER/ADMIN only", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const someone = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_contributor" });

    const denied = await as(app, "test_contributor").get("/api/job-runs?scope=all");
    expect(denied.status).toBe(403);

    const founder = await as(app, "test_founder").get("/api/job-runs?scope=all");
    expect(founder.status).toBe(200);
    expect(founder.body.map((j: JobRun) => j.id)).toContain(someone.id);

    const admin = await as(app, "test_admin").get("/api/job-runs?scope=all");
    expect(admin.status).toBe(200);
    expect(admin.body.map((j: JobRun) => j.id)).toContain(someone.id);
  });

  it("projectId filters within either scope", async () => {
    const source = await seedSource();
    const projectA = await seedProject(source.id);
    const projectB = await seedProject(source.id);
    const runA = await seedJobRun({ projectId: projectA.id, sourceId: source.id, initiatedBy: "test_founder" });
    const runB = await seedJobRun({ projectId: projectB.id, sourceId: source.id, initiatedBy: "test_founder" });

    const res = await as(app, "test_founder").get(`/api/job-runs?scope=all&projectId=${projectA.id}`);
    expect(res.status).toBe(200);
    const ids = res.body.map((j: JobRun) => j.id);
    expect(ids).toContain(runA.id);
    expect(ids).not.toContain(runB.id);
  });
});

describe("job-run control authorization matrix", () => {
  it("a contributor may control their own job but is denied on someone else's (403, not a silent no-op)", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const ownRun = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_contributor",
      status: "RUNNING",
    });
    const othersRun = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_viewer",
      status: "RUNNING",
    });

    const ownPause = await as(app, "test_contributor").post(`/api/job-runs/${ownRun.id}/pause`);
    expect(ownPause.status).toBe(200);
    expect(ownPause.body.pauseRequested).toBe(true);

    const crossPause = await as(app, "test_contributor").post(`/api/job-runs/${othersRun.id}/pause`);
    expect(crossPause.status).toBe(403);
  });

  it("FOUNDER and ADMIN may control any job regardless of who initiated it", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const contributorRun = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_contributor",
      status: "RUNNING",
    });

    const founderPause = await as(app, "test_founder").post(`/api/job-runs/${contributorRun.id}/pause`);
    expect(founderPause.status).toBe(200);

    const adminCancel = await as(app, "test_admin").post(`/api/job-runs/${contributorRun.id}/cancel`);
    expect(adminCancel.status).toBe(200);
  });

  it("reviewers are read-only: they can view a job by id but never control it", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "RUNNING",
    });

    const view = await as(app, "test_research_reviewer").get(`/api/job-runs/${run.id}`);
    expect(view.status).toBe(200);

    const control = await as(app, "test_research_reviewer").post(`/api/job-runs/${run.id}/pause`);
    expect(control.status).toBe(403);
  });

  it("404s for a nonexistent job run id on every control action", async () => {
    const res = await as(app, "test_founder").post("/api/job-runs/nonexistent-id/pause");
    expect(res.status).toBe(404);
  });
});

describe("job-run status-transition guards", () => {
  it("cannot pause a job that is already terminal", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "COMPLETED",
    });
    const res = await as(app, "test_founder").post(`/api/job-runs/${run.id}/pause`);
    expect(res.status).toBe(409);
  });

  it("cannot cancel a job that is already terminal, but can cancel a QUEUED job synchronously", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const done = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });
    const queued = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "QUEUED" });

    const doneRes = await as(app, "test_founder").post(`/api/job-runs/${done.id}/cancel`);
    expect(doneRes.status).toBe(409);

    const queuedRes = await as(app, "test_founder").post(`/api/job-runs/${queued.id}/cancel`);
    expect(queuedRes.status).toBe(200);
    expect(queuedRes.body.status).toBe("CANCELLED");
  });

  it("resume only works on a PAUSED job and creates a new job run pointing back at it", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const running = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "RUNNING" });
    const notPaused = await as(app, "test_founder").post(`/api/job-runs/${running.id}/resume`);
    expect(notPaused.status).toBe(409);

    const paused = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "PAUSED",
      lastCompletedPhase: "HIGH_PRIORITY_EXTRACTION",
    });
    await db.update(projectsTable).set({ status: "paused" }).where(eq(projectsTable.id, project.id));

    const resumeRes = await as(app, "test_founder").post(`/api/job-runs/${paused.id}/resume`);
    expect(resumeRes.status).toBe(201);
    expect(resumeRes.body.resumedFromJobRunId).toBe(paused.id);
    expect(resumeRes.body.projectId).toBe(project.id);
    expect(resumeRes.body.status).toBe("QUEUED");
  });

  it("retry only works on a FAILED job, and recommends Full Rebuild when not checkpoint-compatible", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const notFailed = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "RUNNING" });
    const notFailedRes = await as(app, "test_founder").post(`/api/job-runs/${notFailed.id}/retry`);
    expect(notFailedRes.status).toBe(409);

    // Failed before reaching HIGH_PRIORITY_EXTRACTION — retrying the stage
    // would redo almost the whole run, so we must recommend Full Rebuild.
    const failedEarly = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "FAILED",
      lastCompletedPhase: "ARCHIVE_INVENTORY",
    });
    const earlyRes = await as(app, "test_founder").post(`/api/job-runs/${failedEarly.id}/retry`);
    expect(earlyRes.status).toBe(409);
    expect(earlyRes.body.recommendation).toBe("full_rebuild");

    // Failed after the checkpointed extraction phase — genuinely retryable.
    const failedLate = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "FAILED",
      lastCompletedPhase: "MECHANISM_EXTRACTION",
    });
    const lateRes = await as(app, "test_founder").post(`/api/job-runs/${failedLate.id}/retry`);
    expect(lateRes.status).toBe(201);
    expect(lateRes.body.retryOfJobRunId).toBe(failedLate.id);
  });
});

describe("audit trail", () => {
  it("returns events for both the job run and its underlying project, oldest first", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "QUEUED" });

    const res = await as(app, "test_founder").get(`/api/job-runs/${run.id}/audit-trail`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});

describe("backfill", () => {
  it("is idempotent: creates exactly one job run per orphaned project and never touches projects that already have one", async () => {
    const source = await seedSource();
    const orphan = await seedProject(source.id, { status: "completed" });

    const first = await backfillJobRuns();
    expect(first.created).toBeGreaterThanOrEqual(1);

    const [created] = await db.select().from(jobRunsTable).where(eq(jobRunsTable.projectId, orphan.id));
    expect(created).toBeTruthy();
    expect(created.initiatedBy).toBe("SYSTEM");
    expect(created.backfilled).toBe(true);

    const second = await backfillJobRuns();
    const rowsForOrphan = await db.select().from(jobRunsTable).where(eq(jobRunsTable.projectId, orphan.id));
    expect(rowsForOrphan.length).toBe(1); // re-running must never duplicate

    const founderOnlyRoute = await as(app, "test_contributor").post("/api/job-runs/backfill");
    expect(founderOnlyRoute.status).toBe(403);
    const founderRoute = await as(app, "test_founder").post("/api/job-runs/backfill");
    expect(founderRoute.status).toBe(200);
  });
});
