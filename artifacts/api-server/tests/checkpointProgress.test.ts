import { describe, expect, it, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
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
import { seedTestUsers } from "../src/middlewares/testAuth";
import {
  recordCheckpointResult,
  carryForwardSucceededCheckpoints,
  computeCheckpointProgress,
} from "../src/lib/jobCheckpoints";

// Tests for computeCheckpointProgress: verifies that all count fields,
// health states, and the carriedForward flag are computed accurately from
// persisted rows — nothing is estimated.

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
      filename: "ckpt-progress-fixture.zip",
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

async function seedProject(sourceId: string) {
  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({
      id,
      sourceId,
      name: "Progress Fixture Project",
      rootProjectId: id,
      versionNumber: 1,
      retentionMode: "retained",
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
      status: "RUNNING",
      ...overrides,
    })
    .returning();
  return row;
}

describe("computeCheckpointProgress: empty run", () => {
  it("returns EMPTY health and zero counts when no checkpoint rows exist", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });

    const progress = await computeCheckpointProgress(run.id);
    expect(progress.unitsTotal).toBe(0);
    expect(progress.unitsSucceeded).toBe(0);
    expect(progress.unitsFailed).toBe(0);
    expect(progress.unitsReused).toBe(0);
    expect(progress.aiCallsAvoided).toBe(0);
    expect(progress.checkpointHealth).toBe("EMPTY");
  });
});

describe("computeCheckpointProgress: all succeeded, no carry-forward", () => {
  it("returns COMPLETE health, zero reused, correct AI counts", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });

    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "a1", analysisVersion: project.id },
      { a: 1 }, { value: "ok" },
    );
    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "candidate_persist", unitKey: "p1", analysisVersion: project.id },
      { a: 1 }, { value: "ok" },
    );

    const progress = await computeCheckpointProgress(run.id);
    expect(progress.unitsTotal).toBe(2);
    expect(progress.unitsSucceeded).toBe(2);
    expect(progress.unitsFailed).toBe(0);
    expect(progress.unitsReused).toBe(0);
    expect(progress.aiCallsMade).toBe(1); // architecture_summary is AI type; candidate_persist is not
    expect(progress.aiCallsAvoided).toBe(0);
    expect(progress.checkpointHealth).toBe("COMPLETE");
    expect(progress.progressPercent).toBe(100);
  });
});

describe("computeCheckpointProgress: partial failure", () => {
  it("returns RETRY_AVAILABLE when failed units are retryable, counts match", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });

    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "ok-1", analysisVersion: project.id },
      { a: 1 }, { value: "ok" },
    );
    await db.insert(jobCheckpointsTable).values({
      id: newId("ckpt"),
      jobRunId: run.id,
      projectId: project.id,
      phase: "INVENTION_COMPARISON",
      unitType: "candidate_extraction",
      unitKey: "fail-1",
      analysisVersion: project.id,
      status: "FAILED",
      errorMessage: "timeout",
      retryable: 1,
    });

    const progress = await computeCheckpointProgress(run.id);
    expect(progress.unitsTotal).toBe(2);
    expect(progress.unitsSucceeded).toBe(1);
    expect(progress.unitsFailed).toBe(1);
    expect(progress.retryableFailedUnits).toBe(1);
    expect(progress.checkpointHealth).toBe("RETRY_AVAILABLE");
  });
});

describe("computeCheckpointProgress: carry-forward resume", () => {
  it("sets unitsReused and aiCallsAvoided from carriedForward flag after carryForward", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const pausedRun = await seedJobRun({
      projectId: project.id,
      sourceId: source.id,
      initiatedBy: "test_founder",
      status: "PAUSED",
    });

    // Record two succeeded checkpoints in the paused run
    await recordCheckpointResult(
      { jobRunId: pausedRun.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "architecture_summary", unitKey: "cf-ai", analysisVersion: project.id },
      { a: 1 }, { summary: "arch" },
    );
    await recordCheckpointResult(
      { jobRunId: pausedRun.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "candidate_persist", unitKey: "cf-noai", analysisVersion: project.id },
      { b: 1 }, { result: "persisted" },
    );

    // Create new run and carry forward
    const newRun = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder", status: "RUNNING" });
    await carryForwardSucceededCheckpoints(pausedRun.id, newRun.id);

    const progress = await computeCheckpointProgress(newRun.id);
    expect(progress.unitsTotal).toBe(2);
    expect(progress.unitsSucceeded).toBe(2);
    expect(progress.unitsReused).toBe(2); // both carried forward
    expect(progress.aiCallsAvoided).toBe(1); // only architecture_summary is AI type
    expect(progress.aiCallsMade).toBe(0); // nothing freshly executed
    expect(progress.reusePercent).toBe(100);
    expect(progress.checkpointHealth).toBe("COMPLETE");

    // Verify carriedForward flag is set on the new rows
    const newRows = await db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.jobRunId, newRun.id));
    expect(newRows.every((r) => r.carriedForward === true)).toBe(true);
    // Original rows in paused run are NOT marked carriedForward
    const origRows = await db.select().from(jobCheckpointsTable).where(eq(jobCheckpointsTable.jobRunId, pausedRun.id));
    expect(origRows.every((r) => r.carriedForward === false)).toBe(true);
  });
});

describe("computeCheckpointProgress: health state transitions", () => {
  it("HEALTHY when some succeeded, some pending, none failed", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id);
    const run = await seedJobRun({ projectId: project.id, sourceId: source.id, initiatedBy: "test_founder" });

    await recordCheckpointResult(
      { jobRunId: run.id, projectId: project.id, phase: "MECHANISM_EXTRACTION", unitType: "candidate_persist", unitKey: "done-1", analysisVersion: project.id },
      { a: 1 }, { value: "ok" },
    );
    await db.insert(jobCheckpointsTable).values({
      id: newId("ckpt"),
      jobRunId: run.id,
      projectId: project.id,
      phase: "INVENTION_COMPARISON",
      unitType: "candidate_extraction",
      unitKey: "pending-1",
      analysisVersion: project.id,
      status: "PENDING",
    });

    const progress = await computeCheckpointProgress(run.id);
    expect(progress.checkpointHealth).toBe("HEALTHY");
    expect(progress.unitsPending).toBe(1);
  });
});
