import { describe, expect, it, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { db, notificationsTable, sourcesTable, type Project } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";
import { seedTestUsers } from "../src/middlewares/testAuth";
import { recordAuditEvent } from "../src/lib/audit";
import { emitJobCompletionNotification } from "../src/lib/jobNotifications";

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

function fixtureProject(overrides: Partial<Project> = {}): Project {
  const now = new Date();
  return {
    id: newId("proj"),
    sourceId: "src_fixture",
    name: "Fixture Project",
    status: "completed",
    currentPhase: "COMPLETE",
    totalBatches: 1,
    completedBatches: 1,
    warningCount: 0,
    failureCount: 0,
    evidenceCount: 3,
    candidateCount: 2,
    fileCount: 40,
    totalSizeBytes: 1000,
    architectureSummary: null,
    dbApiMap: null,
    securityFindings: null,
    duplicateMatches: null,
    missingEvidence: null,
    reportObjectPath: null,
    error: null,
    rejectionReason: null,
    rootProjectId: null,
    versionNumber: 1,
    previousVersionId: null,
    analysisMode: "full_rebuild",
    sourceHashAtAnalysis: null,
    retentionMode: "ephemeral",
    rawDeletedAt: null,
    rawDeletionReceipt: null,
    retainedIntelligence: null,
    includeExcludedPaths: false,
    excludedFileSummary: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as Project;
}

describe("emitJobCompletionNotification", () => {
  it("fans a completed run out to FOUNDER + ADMIN only (no reviewer, no contributor/viewer)", async () => {
    const source = await seedSource();
    const project = fixtureProject({ sourceId: source.id, name: "Fan-out fixture" });
    const auditEvent = await recordAuditEvent({
      action: "project.audit_completed",
      entityType: "project",
      entityId: project.id,
    });

    await emitJobCompletionNotification({ project, auditEvent, outcome: "completed" });

    const rows = await db.select().from(notificationsTable).where(eq(notificationsTable.auditEventId, auditEvent.id));
    const recipients = rows.map((r) => r.recipientUserId);
    // The dev DB carries real seeded FOUNDER/ADMIN users beyond the test
    // personas, so assert our fixture recipients are included rather than
    // asserting an exact recipient set.
    expect(recipients).toContain("test_founder");
    expect(recipients).toContain("test_admin");
    expect(recipients).not.toContain("test_contributor");
    expect(recipients).not.toContain("test_viewer");
    expect(rows.every((r) => r.eventType === "ANALYSIS_COMPLETED")).toBe(true);
    expect(rows.every((r) => r.seenAt === null)).toBe(true);
  });

  it("is idempotent: calling it twice for the same audit event never creates duplicate rows", async () => {
    const source = await seedSource();
    const project = fixtureProject({ sourceId: source.id, name: "Idempotency fixture" });
    const auditEvent = await recordAuditEvent({
      action: "project.audit_completed",
      entityType: "project",
      entityId: project.id,
    });

    await emitJobCompletionNotification({ project, auditEvent, outcome: "completed" });
    const firstPassCount = (
      await db.select().from(notificationsTable).where(eq(notificationsTable.auditEventId, auditEvent.id))
    ).length;

    await emitJobCompletionNotification({ project, auditEvent, outcome: "completed" });
    await emitJobCompletionNotification({ project, auditEvent, outcome: "completed" });

    const rows = await db.select().from(notificationsTable).where(eq(notificationsTable.auditEventId, auditEvent.id));
    expect(rows.length).toBe(firstPassCount); // repeat calls must never add duplicate rows
  });

  it("emits ANALYSIS_FAILED with the error message captured in the payload", async () => {
    const source = await seedSource();
    const project = fixtureProject({ sourceId: source.id, name: "Failure fixture", status: "failed", error: "Corrupt ZIP" });
    const auditEvent = await recordAuditEvent({
      action: "project.audit_failed",
      entityType: "project",
      entityId: project.id,
      metadata: { error: "Corrupt ZIP" },
    });

    await emitJobCompletionNotification({ project, auditEvent, outcome: "failed", errorMessage: "Corrupt ZIP" });

    const rows = await db.select().from(notificationsTable).where(eq(notificationsTable.auditEventId, auditEvent.id));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.eventType).toBe("ANALYSIS_FAILED");
      expect((row.payload as { errorMessage?: string }).errorMessage).toBe("Corrupt ZIP");
    }
  });

  it("marks warnings as ANALYSIS_COMPLETED_WITH_WARNINGS", async () => {
    const source = await seedSource();
    const project = fixtureProject({ sourceId: source.id, name: "Warnings fixture", status: "completed_with_warnings", failureCount: 4 });
    const auditEvent = await recordAuditEvent({
      action: "project.audit_completed",
      entityType: "project",
      entityId: project.id,
    });

    await emitJobCompletionNotification({ project, auditEvent, outcome: "completed_with_warnings" });

    const rows = await db.select().from(notificationsTable).where(eq(notificationsTable.auditEventId, auditEvent.id));
    expect(rows.every((r) => r.eventType === "ANALYSIS_COMPLETED_WITH_WARNINGS")).toBe(true);
    expect(rows.every((r) => (r.payload as { filesSkipped?: number }).filesSkipped === 4)).toBe(true);
  });
});

describe("GET /api/notifications and related endpoints", () => {
  it("requires auth", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).get("/api/notifications");
    expect(res.status).toBe(401);
  });

  it("returns only the calling user's own notifications, newest first, and supports mark-read/dismiss/reopen", async () => {
    const source = await seedSource();
    const project = fixtureProject({ sourceId: source.id, name: "API flow fixture" });
    const auditEvent = await recordAuditEvent({
      action: "project.audit_completed",
      entityType: "project",
      entityId: project.id,
    });
    await emitJobCompletionNotification({ project, auditEvent, outcome: "completed" });

    const founderList = await as(app, "test_founder").get("/api/notifications");
    expect(founderList.status).toBe(200);
    const mine = founderList.body.find((n: { auditEventId: string }) => n.auditEventId === auditEvent.id);
    expect(mine).toBeTruthy();
    expect(mine.seenAt).toBeNull();

    const viewerList = await as(app, "test_viewer").get("/api/notifications");
    expect(viewerList.status).toBe(200);
    expect(viewerList.body.find((n: { auditEventId: string }) => n.auditEventId === auditEvent.id)).toBeUndefined();

    const markRes = await as(app, "test_founder").post(`/api/notifications/${mine.id}/read`);
    expect(markRes.status).toBe(200);
    expect(markRes.body.seenAt).not.toBeNull();

    // Another user's id is not ours to mark — must 404, not silently succeed.
    const wrongUserMark = await as(app, "test_viewer").post(`/api/notifications/${mine.id}/read`);
    expect(wrongUserMark.status).toBe(404);

    const dismissRes = await as(app, "test_founder").post(`/api/notifications/${mine.id}/dismiss`);
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.body.dismissedAt).not.toBeNull();

    const feedAfterDismiss = await as(app, "test_founder").get("/api/notifications");
    expect(feedAfterDismiss.body.find((n: { id: string }) => n.id === mine.id)).toBeUndefined();

    const dismissedFeed = await as(app, "test_founder").get("/api/notifications?status=dismissed");
    expect(dismissedFeed.body.find((n: { id: string }) => n.id === mine.id)).toBeTruthy();

    const reopenRes = await as(app, "test_founder").post(`/api/notifications/${mine.id}/reopen`);
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.dismissedAt).toBeNull();
  });

  it("mark-all-read marks every unread notification for the caller and reports the count", async () => {
    const source = await seedSource();
    for (let i = 0; i < 2; i++) {
      const project = fixtureProject({ sourceId: source.id, name: `Bulk fixture ${i}` });
      const auditEvent = await recordAuditEvent({
        action: "project.audit_completed",
        entityType: "project",
        entityId: project.id,
      });
      await emitJobCompletionNotification({ project, auditEvent, outcome: "completed" });
    }

    const before = await as(app, "test_admin").get("/api/notifications/summary");
    expect(before.body.unread).toBeGreaterThanOrEqual(2);

    const bulk = await as(app, "test_admin").post("/api/notifications/mark-all-read");
    expect(bulk.status).toBe(200);
    expect(bulk.body.updated).toBeGreaterThanOrEqual(2);

    const after = await as(app, "test_admin").get("/api/notifications/summary");
    expect(after.body.unread).toBe(0);
  });
});
