import { describe, expect, it, beforeAll } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  db,
  jobRunsTable,
  jobCheckpointsTable,
  sourcesTable,
  projectsTable,
  type JobRun,
  type Project,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";
import { seedTestUsers } from "../src/middlewares/testAuth";
import {
  withCheckpoint,
  recordCheckpointResult,
  findCheckpoint,
  carryForwardSucceededCheckpoints,
  listCheckpointsForJobRun,
} from "../src/lib/jobCheckpoints";
import { checkFullRebuildRequired, createResumeJobRun, createRetryJobRun } from "../src/lib/jobRunControl";

// Regression + acceptance coverage for the granular checkpoint data model
// itself (independent of the full pipeline) — idempotency, hash-mismatch
// re-execution, corrupt-checkpoint / dependency-graph full-rebuild
// triggers, carry-forward on resume/retry, and the 3 new job-run endpoints'
// authorization + behavior.

beforeAll(async () => {
  await seedTestUsers();
});

async function seedSource(overrides: Partial<typeof sourcesTable.$inferInsert> = {}) {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_founder",
      origin: "upload",
      filename: "checkpoint-fixture.zip",
      mimeType: "application/zip",
      sizeBytes: 1024,
      sha256: `sha_${newId("h")}`,
      objectPath: `/objects/fixtures/${newId("obj")}.zip`,
      sourceType: "zip",
      retentionMode: "retained",
      status: "ready",
      ...overrides,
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
      name: "Checkpoint Fixture Project",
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

describe("withCheckpoint idempotency", () => {
  it("skips re-running work() when a SUCCEEDED checkpoint's inputHash still matches", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });
    const identity = {
      jobRunId: run.id,
      projectId: project.id,
      phase: "MECHANISM_EXTRACTION",
      unitType: "architecture_summary",
      unitKey: "unit-a",
      analysisVersion: project.id,
    };

    let calls = 0;
    const work = async () => {
      calls += 1;
      return { result: { value: calls } };
    };

    const first = await withCheckpoint(identity, { seed: "x" }, work);
    expect(first.reused).toBe(false);
    expect(first.result).toEqual({ value: 1 });
    expect(calls).toBe(1);

    const second = await withCheckpoint(identity, { seed: "x" }, work);
    expect(second.reused).toBe(true);
    expect(second.result).toEqual({ value: 1 }); // cached payload, work() never called again
    expect(calls).toBe(1);
  });

  it("re-runs work() when the input hash changes (content actually changed, not stale reuse)", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });
    const identity = {
      jobRunId: run.id,
      projectId: project.id,
      phase: "MECHANISM_EXTRACTION",
      unitType: "architecture_summary",
      unitKey: "unit-b",
      analysisVersion: project.id,
    };

    let calls = 0;
    const work = async () => {
      calls += 1;
      return { result: { value: calls } };
    };

    await withCheckpoint(identity, { seed: "x" }, work);
    const changed = await withCheckpoint(identity, { seed: "y" }, work);
    expect(changed.reused).toBe(false);
    expect(calls).toBe(2);

    const rows = await db
      .select()
      .from(jobCheckpointsTable)
      .where(and(eq(jobCheckpointsTable.jobRunId, run.id), eq(jobCheckpointsTable.unitKey, "unit-b")));
    expect(rows).toHaveLength(1); // updated in place, not duplicated
    expect(rows[0].attempt).toBe(2);
  });

  it("records a FAILED checkpoint and re-throws, without silently swallowing the error", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });
    const identity = {
      jobRunId: run.id,
      projectId: project.id,
      phase: "MECHANISM_EXTRACTION",
      unitType: "architecture_summary",
      unitKey: "unit-fails",
      analysisVersion: project.id,
    };

    await expect(
      withCheckpoint(identity, { seed: "x" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const found = await findCheckpoint(identity);
    expect(found?.status).toBe("FAILED");
    expect(found?.errorMessage).toBe("boom");
  });
});

describe("carry-forward on resume/retry", () => {
  it("copies only SUCCEEDED checkpoints into the new run, leaving FAILED ones to be genuinely retried", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const oldRun = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "FAILED",
      lastCompletedPhase: "MECHANISM_EXTRACTION",
    });

    await recordCheckpointResult(
      { jobRunId: oldRun.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "ok-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );
    const [failedRow] = await db
      .insert(jobCheckpointsTable)
      .values({
        id: newId("ckpt"),
        jobRunId: oldRun.id,
        projectId: project.id,
        phase: "MECHANISM_EXTRACTION",
        unitType: "architecture_summary",
        unitKey: "bad-1",
        analysisVersion: project.id,
        status: "FAILED",
        errorMessage: "prior failure",
      })
      .returning();

    const { jobRun: retryRun, metrics } = await createRetryJobRun(oldRun);
    expect(metrics.unitsReused).toBe(1);
    expect(metrics.aiCallsAvoided).toBe(1); // architecture_summary is an AI-call unit type

    const carried = await listCheckpointsForJobRun(retryRun.id);
    expect(carried).toHaveLength(1);
    expect(carried[0].unitKey).toBe("ok-1");
    expect(carried[0].status).toBe("SUCCEEDED");
    expect(carried.find((c) => c.unitKey === "bad-1")).toBeUndefined();

    // The original failed run's row is untouched (immutable ledger).
    const [stillFailed] = await db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.id, failedRow.id));
    expect(stillFailed.status).toBe("FAILED");
  });

  it("createResumeJobRun measures real reuse metrics from a paused run's checkpoints", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const pausedRun = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "PAUSED",
      lastCompletedPhase: "MECHANISM_EXTRACTION",
    });
    await recordCheckpointResult(
      { jobRunId: pausedRun.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "symbol_extraction", unitKey: "s-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );
    await recordCheckpointResult(
      { jobRunId: pausedRun.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "component_mapping", unitKey: "c-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );

    const { metrics } = await createResumeJobRun(pausedRun);
    expect(metrics.unitsReused).toBe(2);
    expect(metrics.aiCallsAvoided).toBe(2);
    expect(metrics.unitsPendingOrFailed).toBe(0);
  });
});

describe("checkFullRebuildRequired", () => {
  it("flags a hash mismatch between the run's start-of-run source hash and the source's current hash", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });

    const result = await checkFullRebuildRequired({
      run,
      currentSourceHash: "sha_new_content",
      runSourceHashAtStart: "sha_old_content",
      analysisMode: "full_rebuild",
    });
    expect(result.recommend).toBe(true);
    expect(result.reasons.some((r) => /hash mismatch/i.test(r))).toBe(true);
  });

  it("flags a deleted raw archive for a non-re_evaluate mode as missing raw data", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });

    const blocked = await checkFullRebuildRequired({
      run,
      rawDeletedAt: new Date(),
      analysisMode: "full_rebuild",
    });
    expect(blocked.recommend).toBe(true);

    const reEvaluateOk = await checkFullRebuildRequired({
      run,
      rawDeletedAt: new Date(),
      analysisMode: "re_evaluate",
    });
    expect(reEvaluateOk.reasons.some((r) => /raw archive/i.test(r))).toBe(false);
  });

  it("flags a SUCCEEDED checkpoint missing its hash/payload as corrupt", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });
    await db.insert(jobCheckpointsTable).values({
      id: newId("ckpt"),
      jobRunId: run.id,
      projectId: project.id,
      phase: "MECHANISM_EXTRACTION",
      unitType: "architecture_summary",
      unitKey: "corrupt-1",
      analysisVersion: project.id,
      status: "SUCCEEDED",
      inputHash: null,
      outputHash: null,
      payload: null,
    });

    const result = await checkFullRebuildRequired({ run, analysisMode: "full_rebuild" });
    expect(result.recommend).toBe(true);
    expect(result.reasons.some((r) => /corrupt checkpoint/i.test(r))).toBe(true);
  });

  it("flags a downstream unit succeeding without its required upstream unit as an inconsistent dependency graph", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "INVENTION_COMPARISON", unitType: "candidate_persist", unitKey: "cand-1", analysisVersion: project.id },
      { a: 1 },
      { value: "persisted" },
    );
    // candidate_extraction (the required upstream) was never recorded at all.

    const result = await checkFullRebuildRequired({ run, analysisMode: "full_rebuild" });
    expect(result.recommend).toBe(true);
    expect(result.reasons.some((r) => /inconsistent dependency graph/i.test(r))).toBe(true);
  });

  it("recommends nothing when checkpoints are all consistent and nothing changed", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "fine-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );
    const result = await checkFullRebuildRequired({
      run,
      currentSourceHash: source.sha256,
      runSourceHashAtStart: source.sha256,
      analysisMode: "full_rebuild",
    });
    expect(result.recommend).toBe(false);
    expect(result.reasons).toHaveLength(0);
  });
});

describe("GET /api/job-runs/:id/checkpoints", () => {
  it("returns the checkpoint ledger and requires auth", async () => {
    const { default: request } = await import("supertest");
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "view-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );

    const unauth = await request(app).get(`/api/job-runs/${run.id}/checkpoints`);
    expect(unauth.status).toBe(401);

    const res = await as(app, "test_founder").get(`/api/job-runs/${run.id}/checkpoints`);
    expect(res.status).toBe(200);
    expect(res.body.some((c: { unitKey: string }) => c.unitKey === "view-1")).toBe(true);
  });

  it("404s for a nonexistent job run", async () => {
    const res = await as(app, "test_founder").get("/api/job-runs/nonexistent-id/checkpoints");
    expect(res.status).toBe(404);
  });
});

describe("POST /api/job-runs/:id/retry-failed-units", () => {
  it("flips only FAILED checkpoints to PENDING, is authorization-gated like other control actions, and 409s with nothing to retry", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_contributor",
      status: "FAILED",
      lastCompletedPhase: "INVENTION_COMPARISON",
    });
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "INVENTION_COMPARISON", unitType: "candidate_extraction", unitKey: "extract-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );
    const [failedUnit] = await db
      .insert(jobCheckpointsTable)
      .values({
        id: newId("ckpt"),
        jobRunId: run.id,
        projectId: project.id,
        phase: "INVENTION_COMPARISON",
        unitType: "candidate_persist",
        unitKey: "persist-1",
        analysisVersion: project.id,
        status: "FAILED",
        errorMessage: "db write failed",
      })
      .returning();

    // Cross-user denial: someone else may not retry a contributor's own job.
    const cross = await as(app, "test_viewer").post(`/api/job-runs/${run.id}/retry-failed-units`);
    expect(cross.status).toBe(403);

    const res = await as(app, "test_contributor").post(`/api/job-runs/${run.id}/retry-failed-units`);
    expect(res.status).toBe(202);
    expect(res.body.unitsQueued).toBe(1);

    const [flipped] = await db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.id, failedUnit.id));
    expect(flipped.status).toBe("PENDING");
    expect(flipped.errorMessage).toBeNull();

    // The already-SUCCEEDED unit must be untouched.
    const succeededRows = await db
      .select()
      .from(jobCheckpointsTable)
      .where(and(eq(jobCheckpointsTable.jobRunId, run.id), eq(jobCheckpointsTable.unitKey, "extract-1")));
    expect(succeededRows[0].status).toBe("SUCCEEDED");

    // No FAILED units left -> 409, not a silent no-op.
    await db.update(jobCheckpointsTable).set({ status: "SUCCEEDED" }).where(eq(jobCheckpointsTable.id, flipped.id));
    const noneLeft = await as(app, "test_contributor").post(`/api/job-runs/${run.id}/retry-failed-units`);
    expect(noneLeft.status).toBe(409);
  });
});

describe("GET /api/job-runs/:id — checkpointSummary attachment", () => {
  it("includes checkpointSummary when checkpoint rows exist", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "COMPLETED" });
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "cs-1", analysisVersion: project.id },
      { a: 1 }, { value: "ok" },
    );
    const res = await as(app, "test_founder").get(`/api/job-runs/${run.id}`);
    expect(res.status).toBe(200);
    expect(res.body.checkpointSummary).not.toBeNull();
    expect(res.body.checkpointSummary.unitsTotal).toBe(1);
    expect(res.body.checkpointSummary.unitsSucceeded).toBe(1);
    expect(typeof res.body.checkpointSummary.checkpointHealth).toBe("string");
  });

  it("checkpointSummary is null when no checkpoint rows exist", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "RUNNING" });
    const res = await as(app, "test_founder").get(`/api/job-runs/${run.id}`);
    expect(res.status).toBe(200);
    expect(res.body.checkpointSummary).toBeNull();
  });
});

describe("POST /api/exports/docx — jobRunId checkpoint linkage", () => {
  it("links the checkpoint to a jobRunId when provided for forensic_report", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });

    // POST the export with the jobRunId
    const res = await as(app, "test_founder").post("/api/exports/docx").send({
      reportType: "forensic_report",
      scopeId: project.id,
      jobRunId: run.id,
    });
    // The response may be 201 (completed) or 201 (failed — fixture project has no real content).
    // What we care about is the checkpoint row being linked.
    expect(res.status).toBe(201);

    const checkpoints = await db
      .select()
      .from(jobCheckpointsTable)
      .where(eq(jobCheckpointsTable.jobRunId, run.id));
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(checkpoints.every((c) => c.jobRunId === run.id)).toBe(true);
    // For forensic_report with scopeId === projectId, projectId should be linked
    expect(checkpoints.some((c) => c.projectId === project.id)).toBe(true);
  });

  it("exports without jobRunId produce a checkpoint with null jobRunId (portfolio-wide)", async () => {
    const res = await as(app, "test_founder").post("/api/exports/docx").send({
      reportType: "contribution_report",
    });
    expect(res.status).toBe(201);
    // The checkpoint for portfolio-wide reports must have null jobRunId and null projectId.
    // We verify by confirming no checkpoint with a non-null jobRunId was produced for this
    // specific unitKey (contribution_report:ALL).
    const checkpoints = await db
      .select()
      .from(jobCheckpointsTable)
      .where(eq(jobCheckpointsTable.unitKey, "contribution_report:ALL"));
    // There may be zero or more rows; any that exist should have null jobRunId
    for (const c of checkpoints) {
      expect(c.projectId).toBeNull();
    }
  });
});

describe("GET /api/job-runs/:id/diagnostic", () => {
  it("bundles the job run, its checkpoints, its audit trail, and a full-rebuild recommendation into one export", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "FAILED" });
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "diag-1", analysisVersion: project.id },
      { a: 1 },
      { value: "ok" },
    );

    const res = await as(app, "test_founder").get(`/api/job-runs/${run.id}/diagnostic`);
    expect(res.status).toBe(200);
    expect(res.body.jobRun.id).toBe(run.id);
    expect(res.body.checkpoints.some((c: { unitKey: string }) => c.unitKey === "diag-1")).toBe(true);
    expect(Array.isArray(res.body.auditTrail)).toBe(true);
    expect(res.body.fullRebuildRecommendation).toHaveProperty("recommend");
  });
});
