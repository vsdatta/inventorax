import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  sourcesTable,
  projectsTable,
  inventionsTable,
  commercializationReadinessTable,
  invalidationRecordsTable,
  researchContributionsTable,
  publicationCandidatesTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";
import {
  recordInvalidation,
  recomputeInvalidatedReadinessScores,
  recomputeInvalidatedResearchContributions,
  recomputeInvalidatedPublicationCandidates,
  explainInvalidation,
} from "../src/lib/invalidationEngine";

// Deterministic direct-seed coverage for the invalidation engine: opening
// tickets, resolving exactly those tickets (never a full sweep), repeat
// invalidation / idempotency, retry after failure, history preservation,
// the change explainer, and authorization on the founder-triggered route.

async function seedSource() {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename: "invalidation-fixture.zip",
      mimeType: "application/zip",
      sizeBytes: 10,
      sha256: newId("sha"),
      objectPath: `test/${newId()}`,
      sourceType: "zip",
      retentionMode: "retained",
    })
    .returning();
  return source;
}

async function seedProject(sourceId: string, name: string) {
  const [project] = await db
    .insert(projectsTable)
    .values({ id: newId("proj"), sourceId, name, versionNumber: 1, retentionMode: "retained" })
    .returning();
  return project;
}

async function seedInvention(title: string) {
  const [inv] = await db
    .insert(inventionsTable)
    .values({
      id: newId("inv"),
      title,
      description: "invalidation engine fixture",
      status: "VERIFIED",
      patentLabel: "none",
      aiAssistanceUsed: "unknown",
    })
    .returning();
  return inv;
}

describe("recordInvalidation", () => {
  it("does not open a second ticket for the same entity + revision while one is still open (idempotent repeat invalidation)", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-idempotent-test");
    const inv = await seedInvention("Idempotency fixture invention");

    const params = {
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-1",
      entityType: "commercialization_readiness" as const,
      entityId: inv.id,
      cause: "EVIDENCE_CHANGED" as const,
      explanationChain: ["fixture chain"],
    };
    const first = await recordInvalidation(params);
    const second = await recordInvalidation(params);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.record.id).toBe(first.record.id);

    const rows = await db
      .select()
      .from(invalidationRecordsTable)
      .where(eq(invalidationRecordsTable.entityId, inv.id));
    expect(rows).toHaveLength(1);
  });

  it("opens a NEW ticket once the prior one is resolved, for a different revision", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-new-revision-test");
    const inv = await seedInvention("New revision fixture invention");

    await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-1",
      entityType: "commercialization_readiness",
      entityId: inv.id,
      cause: "EVIDENCE_CHANGED",
      explanationChain: ["first change"],
    });
    await recomputeInvalidatedReadinessScores({ entityIds: [inv.id] });

    const second = await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v2`,
      sourceRevision: "rev-2",
      entityType: "commercialization_readiness",
      entityId: inv.id,
      cause: "EVIDENCE_CHANGED",
      explanationChain: ["second change"],
    });
    expect(second.created).toBe(true);

    const rows = await db
      .select()
      .from(invalidationRecordsTable)
      .where(eq(invalidationRecordsTable.entityId, inv.id));
    expect(rows).toHaveLength(2);
    // History preserved: the first (resolved) record's causal fields are untouched.
    const resolved = rows.find((r) => r.sourceRevision === "rev-1");
    expect(resolved?.explanationChain).toEqual(["first change"]);
    expect(resolved?.recomputedAt).toBeTruthy();
  });
});

describe("recomputeInvalidatedReadinessScores", () => {
  it("recomputes only entities with an open ticket, leaving others untouched (scoped, not a full sweep)", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-scoped-recompute-test");
    const staleInv = await seedInvention("Scoped-stale fixture invention");
    const untouchedInv = await seedInvention("Scoped-untouched fixture invention");

    // Give both an initial score so staleness has something to diff against.
    const staleFirst = await as(app, "test_founder").post(
      `/api/inventions/${staleInv.id}/commercialization-readiness/compute`,
    );
    const untouchedFirst = await as(app, "test_founder").post(
      `/api/inventions/${untouchedInv.id}/commercialization-readiness/compute`,
    );
    expect(staleFirst.status).toBe(201);
    expect(untouchedFirst.status).toBe(201);

    await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-scoped",
      entityType: "commercialization_readiness",
      entityId: staleInv.id,
      cause: "EVIDENCE_CHANGED",
      explanationChain: ["scoped fixture"],
    });

    const result = await recomputeInvalidatedReadinessScores({ entityIds: [staleInv.id] });
    expect(result.recomputedCount).toBe(1);
    expect(result.entityIds).toEqual([staleInv.id]);

    const staleRows = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, staleInv.id));
    expect(staleRows).toHaveLength(2); // recomputed: a second row exists

    const untouchedRows = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, untouchedInv.id));
    expect(untouchedRows).toHaveLength(1); // reused: still exactly the original row

    const ticket = (
      await db
        .select()
        .from(invalidationRecordsTable)
        .where(eq(invalidationRecordsTable.entityId, staleInv.id))
    )[0];
    expect(ticket.recomputedAt).toBeTruthy();

    // Idempotent retry: calling again with no open tickets left is a no-op.
    const again = await recomputeInvalidatedReadinessScores({ entityIds: [staleInv.id] });
    expect(again.recomputedCount).toBe(0);
  });

  it("marks a ticket failed (not silently dropped) when the underlying invention no longer exists, and a fresh ticket can retry", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-failure-test");
    const ghostInventionId = newId("inv"); // never actually inserted

    await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-failure",
      entityType: "commercialization_readiness",
      entityId: ghostInventionId,
      cause: "EVIDENCE_CHANGED",
      explanationChain: ["failure fixture"],
    });

    const result = await recomputeInvalidatedReadinessScores({ entityIds: [ghostInventionId] });
    expect(result.recomputedCount).toBe(0);
    expect(result.failedCount).toBe(1);

    const explanation = await explainInvalidation("commercialization_readiness", ghostInventionId);
    expect(explanation.status).toBe("failed");
    expect(explanation.errorMessage).toBeTruthy();

    // A new revision opens a fresh ticket even though the previous one failed.
    const retryTicket = await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v2`,
      sourceRevision: "rev-failure-retry",
      entityType: "commercialization_readiness",
      entityId: ghostInventionId,
      cause: "MANUAL_OVERRIDE",
      explanationChain: ["retry fixture"],
    });
    expect(retryTicket.created).toBe(true);
  });
});

describe("recomputeInvalidatedPublicationCandidates", () => {
  it("regenerates only publication candidates with an open ticket", async () => {
    const [contribution] = await db
      .insert(researchContributionsTable)
      .values({ id: newId("rc"), title: "Invalidation engine publication fixture" })
      .returning();
    const [publication] = await db
      .insert(publicationCandidatesTable)
      .values({
        id: newId("pub"),
        workingTitle: "Fixture publication",
        contributionId: contribution.id,
        publicationType: "technical_report",
      })
      .returning();

    const source = await seedSource();
    const project = await seedProject(source.id, "inval-publication-test");
    await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-pub",
      entityType: "publication_candidate",
      entityId: publication.id,
      cause: "CONTRIBUTION_CHANGED",
      explanationChain: ["publication fixture"],
    });

    const result = await recomputeInvalidatedPublicationCandidates({ entityIds: [publication.id] });
    expect(result.recomputedCount).toBe(1);

    const explanation = await explainInvalidation("publication_candidate", publication.id);
    expect(explanation.status).toBe("recomputed");
    expect(explanation.explanationChain).toEqual(["publication fixture"]);
  });
});

describe("recomputeInvalidatedResearchContributions", () => {
  it("resolves an open research_contribution ticket with a routine numeric refresh applied directly, no revision needed", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-contribution-routine-test");
    const [contribution] = await db
      .insert(researchContributionsTable)
      .values({ id: newId("rc"), title: "Invalidation engine contribution fixture (routine)", mechanismSummary: "m", noveltyStatement: "n" })
      .returning();

    await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-contrib-routine",
      entityType: "research_contribution",
      entityId: contribution.id,
      cause: "EVIDENCE_CHANGED",
      explanationChain: ["contribution routine fixture"],
    });

    const result = await recomputeInvalidatedResearchContributions({ entityIds: [contribution.id] });
    expect(result.recomputedCount).toBe(1);
    expect(result.reviewRequiredCount).toBe(0);

    const explanation = await explainInvalidation("research_contribution", contribution.id);
    expect(explanation.status).toBe("recomputed");
  });

  it("marks a ticket failed when the underlying contribution no longer exists", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-contribution-failure-test");
    const ghostId = newId("rc");

    await recordInvalidation({
      projectId: project.id,
      analysisVersion: `${project.id}:v1`,
      sourceRevision: "rev-contrib-failure",
      entityType: "research_contribution",
      entityId: ghostId,
      cause: "EVIDENCE_CHANGED",
      explanationChain: ["contribution failure fixture"],
    });

    const result = await recomputeInvalidatedResearchContributions({ entityIds: [ghostId] });
    expect(result.failedCount).toBe(1);
  });
});

describe("explainInvalidation", () => {
  it("reports never_invalidated for an entity with no ticket at all", async () => {
    const explanation = await explainInvalidation("commercialization_readiness", newId("inv"));
    expect(explanation.status).toBe("never_invalidated");
  });
});

describe("POST /api/projects/:id/process-invalidations authorization", () => {
  it("rejects a non-privileged role", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-authz-test");
    const res = await as(app, "test_viewer").post(`/api/projects/${project.id}/process-invalidations`);
    expect(res.status).toBe(403);
  });

  it("requires auth entirely", async () => {
    const { default: request } = await import("supertest");
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-authz-noauth-test");
    const res = await request(app).post(`/api/projects/${project.id}/process-invalidations`);
    expect(res.status).toBe(401);
  });

  it("allows a founder to trigger scoped processing and returns measured (not estimated) counts, including the new contributions field", async () => {
    const source = await seedSource();
    const project = await seedProject(source.id, "inval-authz-founder-test");
    const res = await as(app, "test_founder").post(`/api/projects/${project.id}/process-invalidations`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("readiness.recomputedCount");
    expect(res.body).toHaveProperty("contributions.recomputedCount");
    expect(res.body).toHaveProperty("contributions.revisionsProposedCount");
    expect(res.body).toHaveProperty("publications.recomputedCount");
    expect(res.body).toHaveProperty("publications.revisionsProposedCount");
    expect(typeof res.body.durationMs).toBe("number");
  });
});
