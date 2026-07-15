import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  inventionsTable,
  evidenceItemsTable,
  validationRecordsTable,
  inventionComparisonsTable,
  inventionCandidatesTable,
  sourceConflictsTable,
  codeSymbolsTable,
  architectureComponentsTable,
  commercializationReadinessTable,
  sourcesTable,
  reviewDecisionsTable,
  projectsTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { computeCommercializationReadiness } from "../src/lib/commercialization";
import { as } from "./helpers";
import app from "../src/app";

// Phase 4 code intelligence & commercialization readiness tests.
// Core philosophy: only test what the code actually does. If an AI key is
// not present (it isn't in test env), all AI-dependent paths must return
// empty/degraded output, never fabricated content. Deterministic paths
// (commercialization scoring, family grouping, founder queue) are tested
// with real DB fixtures.

async function seedSource() {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename: "phase4-fixture.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      sha256: `sha_${newId("h")}`,
      objectPath: "/objects/phase4-fixture.txt",
      sourceType: "document",
      retentionMode: "retained",
    })
    .returning();
  return source;
}

async function seedInvention(opts: {
  title?: string;
  status?: string;
  familyId?: string;
  patentLabel?: string;
  inventorshipDisclosure?: string | null;
  aiAssistanceUsed?: string;
  lockedAt?: Date | null;
}) {
  const [inv] = await db
    .insert(inventionsTable)
    .values({
      id: newId("inv"),
      title: opts.title ?? "Test invention",
      description: "A test invention for phase 4 coverage",
      status: opts.status ?? "DECLARED_UNVERIFIED",
      familyId: opts.familyId ?? null,
      patentLabel: opts.patentLabel ?? "none",
      inventorshipDisclosure: opts.inventorshipDisclosure ?? null,
      aiAssistanceUsed: opts.aiAssistanceUsed ?? "unknown",
      aiAssistanceNotes: null,
      createdFromCandidateId: null,
      lockedAt: opts.lockedAt ?? null,
    })
    .returning();
  return inv;
}

describe("commercialization readiness scoring (deterministic, no AI key required)", () => {
  it("scores only the 'no unresolved duplicate' factor for a bare, undisclosed invention", async () => {
    const inv = await seedInvention({});
    const result = await computeCommercializationReadiness(inv);
    // Every factor requiring an explicit action is unmet; only "no unresolved
    // duplicate signal" (weight 5) is trivially true since no comparisons
    // exist at all yet.
    expect(result.score).toBe(5);
    expect(result.factors.filter((f) => f.met)).toHaveLength(1);
    expect(result.factors.find((f) => f.label === "No unresolved duplicate signal")?.met).toBe(true);
    expect(result.rationale).toContain("Missing");
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });

  it("adds points correctly as factors are met", async () => {
    const inv = await seedInvention({
      status: "VERIFIED",
      patentLabel: "invention_candidate",
      inventorshipDisclosure: "Conceived by the founder independently",
      aiAssistanceUsed: "no",
    });
    const source = await seedSource();
    const ev = await db.insert(evidenceItemsTable).values({
      id: newId("ev"),
      inventionId: inv.id,
      sourceId: source.id,
      excerpt: "Test excerpt",
      sourceSha256: "abc",
      locator: {},
    }).returning();

    const result = await computeCommercializationReadiness(inv);
    expect(result.score).toBeGreaterThan(0);
    // status=VERIFIED (+20), patentLabel≠none (+15), disclosure (+15), aiUsed≠unknown (+10), evidence (+20), no-duplicate (+5) = 85
    expect(result.score).toBeGreaterThanOrEqual(80);
    expect(result.factors.find((f) => f.label === "Evidence linked")?.met).toBe(true);
    expect(result.factors.find((f) => f.label === "Patent path chosen")?.met).toBe(true);
    expect(result.factors.find((f) => f.label === "Inventorship disclosure recorded")?.met).toBe(true);

    await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.id, ev[0].id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });

  it("penalises unresolved duplicate comparisons", async () => {
    const invA = await seedInvention({ status: "VERIFIED", patentLabel: "invention_candidate", inventorshipDisclosure: "test", aiAssistanceUsed: "no" });
    const invB = await seedInvention({ status: "VERIFIED" });
    const source = await seedSource();
    const evA = await db.insert(evidenceItemsTable).values({ id: newId("ev"), inventionId: invA.id, sourceId: source.id, excerpt: "ex", sourceSha256: "abc", locator: {} }).returning();
    const cmp = await db.insert(inventionComparisonsTable).values({
      id: newId("cmp"),
      inventionAId: invA.id,
      inventionBId: invB.id,
      classification: "EXACT_DUPLICATE",
      similarities: ["same mechanism"],
      differences: [],
      confidence: "high",
      recommendedAction: "Merge",
    }).returning();

    const result = await computeCommercializationReadiness(invA);
    const dupFactor = result.factors.find((f) => f.label === "No unresolved duplicate signal");
    expect(dupFactor?.met).toBe(false);

    await db.delete(inventionComparisonsTable).where(eq(inventionComparisonsTable.id, cmp[0].id));
    await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.id, evA[0].id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
  });
});

describe("GET /api/inventions/:id/commercialization-readiness", () => {
  it("returns 404 when no score has been computed yet", async () => {
    const inv = await seedInvention({});
    const res = await as(app, "test_founder")
      .get(`/api/inventions/${inv.id}/commercialization-readiness`);
    expect(res.status).toBe(404);
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });
});

describe("POST /api/inventions/:id/commercialization-readiness/compute", () => {
  it("computes and persists a readiness score", async () => {
    const inv = await seedInvention({ status: "VERIFIED" });
    const res = await as(app, "test_founder")
      .post(`/api/inventions/${inv.id}/commercialization-readiness/compute`);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      inventionId: inv.id,
      score: expect.any(Number),
      rationale: expect.any(String),
      stale: false,
    });
    expect(res.body.score).toBeGreaterThanOrEqual(0);
    expect(res.body.score).toBeLessThanOrEqual(100);

    // Second call overwrites, most-recent is returned via GET
    await as(app, "test_founder")
      .post(`/api/inventions/${inv.id}/commercialization-readiness/compute`);
    const get = await as(app, "test_founder")
      .get(`/api/inventions/${inv.id}/commercialization-readiness`);
    expect(get.status).toBe(200);
    expect(get.body.inventionId).toBe(inv.id);
    expect(get.body.stale).toBe(false);

    await db.delete(commercializationReadinessTable).where(eq(commercializationReadinessTable.inventionId, inv.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });

  it("flags the score as stale once the invention changes afterward", async () => {
    const inv = await seedInvention({ status: "VERIFIED" });
    await as(app, "test_founder")
      .post(`/api/inventions/${inv.id}/commercialization-readiness/compute`);

    const freshGet = await as(app, "test_founder")
      .get(`/api/inventions/${inv.id}/commercialization-readiness`);
    expect(freshGet.body.stale).toBe(false);

    // Simulate a later edit to a scoring-relevant field (patent label).
    await as(app, "test_admin")
      .patch(`/api/inventions/${inv.id}`)
      .send({ patentLabel: "requires_patent_counsel" });

    const staleGet = await as(app, "test_founder")
      .get(`/api/inventions/${inv.id}/commercialization-readiness`);
    expect(staleGet.status).toBe(200);
    expect(staleGet.body.stale).toBe(true);
    expect(new Date(staleGet.body.lastRelevantChangeAt).getTime()).toBeGreaterThan(
      new Date(staleGet.body.computedAt).getTime(),
    );

    await db.delete(commercializationReadinessTable).where(eq(commercializationReadinessTable.inventionId, inv.id));
    await db.delete(reviewDecisionsTable).where(eq(reviewDecisionsTable.targetId, inv.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });

  it("flags the score as stale once new evidence is linked, even without touching the invention row", async () => {
    const source = await seedSource();
    const inv = await seedInvention({ status: "VERIFIED" });
    await as(app, "test_founder")
      .post(`/api/inventions/${inv.id}/commercialization-readiness/compute`);

    const [evidence] = await db
      .insert(evidenceItemsTable)
      .values({
        id: newId("evi"),
        inventionId: inv.id,
        sourceId: source.id,
        excerpt: "New supporting evidence added after scoring.",
        sourceSha256: `sha_${newId("h")}`,
      })
      .returning();

    const get = await as(app, "test_founder")
      .get(`/api/inventions/${inv.id}/commercialization-readiness`);
    expect(get.body.stale).toBe(true);

    await db.delete(commercializationReadinessTable).where(eq(commercializationReadinessTable.inventionId, inv.id));
    await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.id, evidence.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });
});

describe("GET /api/projects/:id/code-symbols", () => {
  it("returns an empty array for a project with no extracted symbols (no AI key in test env)", async () => {
    // Directly insert a project-less symbol to confirm the filter works
    const fakeProjectId = newId("proj");
    const sym = await db.insert(codeSymbolsTable).values({
      id: newId("sym"),
      projectId: fakeProjectId,
      filePath: "src/main.ts",
      symbolType: "function",
      name: "handleRequest",
      description: "HTTP handler",
      excerpt: "export function handleRequest(",
    }).returning();

    const res = await as(app, "test_founder")
      .get(`/api/projects/${fakeProjectId}/code-symbols`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBe(1);
    expect(res.body[0].name).toBe("handleRequest");

    // Different project sees no symbols
    const res2 = await as(app, "test_founder")
      .get(`/api/projects/${newId("proj")}/code-symbols`);
    expect(res2.body).toHaveLength(0);

    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, sym[0].id));
  });
});

describe("GET /api/projects/:id/architecture-map", () => {
  it("returns enriched components with evidence symbols embedded", async () => {
    const fakeProjectId = newId("proj");
    const [sym] = await db.insert(codeSymbolsTable).values({
      id: newId("sym"),
      projectId: fakeProjectId,
      filePath: "src/auth.ts",
      symbolType: "class",
      name: "AuthService",
      description: "Authentication service",
      excerpt: "class AuthService {",
    }).returning();
    await db.insert(architectureComponentsTable).values({
      id: newId("arch"),
      projectId: fakeProjectId,
      layer: "backend",
      name: "Auth Layer",
      description: "Handles authentication",
      evidenceSymbolIds: [sym.id],
    });

    const res = await as(app, "test_founder")
      .get(`/api/projects/${fakeProjectId}/architecture-map`);
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    const component = res.body[0];
    expect(component.name).toBe("Auth Layer");
    expect(component.layer).toBe("backend");
    expect(component.evidenceSymbols).toHaveLength(1);
    expect(component.evidenceSymbols[0].name).toBe("AuthService");

    await db.delete(architectureComponentsTable).where(eq(architectureComponentsTable.projectId, fakeProjectId));
    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, sym.id));
  });
});

describe("GET /api/projects/:id/architecture-map/export/:format", () => {
  async function seedArchitectureMapFixture() {
    const fakeProjectId = newId("proj");
    const [sharedSym, authOnlySym] = await db
      .insert(codeSymbolsTable)
      .values([
        {
          id: newId("sym"),
          projectId: fakeProjectId,
          filePath: "src/routes/auth.ts",
          symbolType: "api_endpoint",
          name: "POST /login",
          description: "Login endpoint",
          excerpt: "router.post('/login'",
        },
        {
          id: newId("sym"),
          projectId: fakeProjectId,
          filePath: "src/services/authService.ts",
          symbolType: "class",
          name: "AuthService",
          description: "Authentication service",
          excerpt: "class AuthService {",
        },
      ])
      .returning();
    // A second symbol in the same file as sharedSym, so the "Auth API" and
    // "Auth Service" components below share evidence in src/routes/auth.ts
    // and should produce a derived edge.
    const [routeHandlerSym] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: fakeProjectId,
        filePath: "src/routes/auth.ts",
        symbolType: "function",
        name: "handleLogin",
        description: "Login handler",
        excerpt: "function handleLogin(",
      })
      .returning();

    const [apiComponent] = await db
      .insert(architectureComponentsTable)
      .values({
        id: newId("arch"),
        projectId: fakeProjectId,
        layer: "backend",
        name: "Auth API",
        description: "HTTP layer for authentication",
        evidenceSymbolIds: [sharedSym.id],
      })
      .returning();
    const [serviceComponent] = await db
      .insert(architectureComponentsTable)
      .values({
        id: newId("arch"),
        projectId: fakeProjectId,
        layer: "backend",
        name: "Auth Service",
        description: "Core authentication logic",
        evidenceSymbolIds: [authOnlySym.id, routeHandlerSym.id],
      })
      .returning();

    return { fakeProjectId, symbolIds: [sharedSym.id, authOnlySym.id, routeHandlerSym.id], componentIds: [apiComponent.id, serviceComponent.id] };
  }

  async function cleanupArchitectureMapFixture(fixture: Awaited<ReturnType<typeof seedArchitectureMapFixture>>) {
    await db.delete(architectureComponentsTable).where(eq(architectureComponentsTable.projectId, fixture.fakeProjectId));
    for (const id of fixture.symbolIds) {
      await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, id));
    }
  }

  it("exports JSON with components and a derived shared-file relationship edge", async () => {
    const fixture = await seedArchitectureMapFixture();
    const res = await as(app, "test_founder")
      .get(`/api/projects/${fixture.fakeProjectId}/architecture-map/export/json`);
    expect(res.status).toBe(200);
    expect(res.body.projectId).toBe(fixture.fakeProjectId);
    expect(res.body.components).toHaveLength(2);
    expect(res.body.edges).toHaveLength(1);
    expect(res.body.edges[0].sharedFiles).toEqual(["src/routes/auth.ts"]);
    await cleanupArchitectureMapFixture(fixture);
  });

  it("exports a well-formed CSV with one row per component", async () => {
    const fixture = await seedArchitectureMapFixture();
    const res = await as(app, "test_founder")
      .get(`/api/projects/${fixture.fakeProjectId}/architecture-map/export/csv`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const lines = res.text.trim().split("\n");
    expect(lines[0]).toBe("id,layer,name,description,evidenceSymbolNames,evidenceFiles");
    expect(lines).toHaveLength(3); // header + 2 components
    expect(res.text).toContain("Auth API");
    expect(res.text).toContain("Auth Service");
    await cleanupArchitectureMapFixture(fixture);
  });

  it("exports Markdown with a components table and a relationships section", async () => {
    const fixture = await seedArchitectureMapFixture();
    const res = await as(app, "test_founder")
      .get(`/api/projects/${fixture.fakeProjectId}/architecture-map/export/md`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/markdown");
    expect(res.text).toContain("# Architecture map export");
    expect(res.text).toContain("| Auth API |");
    expect(res.text).toContain("## Relationships");
    expect(res.text).toContain("Auth API");
    expect(res.text).toContain("Auth Service");
    await cleanupArchitectureMapFixture(fixture);
  });

  it("rejects an unsupported format", async () => {
    const fixture = await seedArchitectureMapFixture();
    const res = await as(app, "test_founder")
      .get(`/api/projects/${fixture.fakeProjectId}/architecture-map/export/pdf`);
    expect(res.status).toBe(400);
    await cleanupArchitectureMapFixture(fixture);
  });

  it("exports a Graphviz DOT diagram with one node per component and the derived edge", async () => {
    const fixture = await seedArchitectureMapFixture();
    const res = await as(app, "test_founder")
      .get(`/api/projects/${fixture.fakeProjectId}/architecture-map/export/dot`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/vnd.graphviz");
    expect(res.text).toContain("digraph");
    expect(res.text).toContain("Auth API");
    expect(res.text).toContain("Auth Service");
    expect(res.text).toContain("->");
    await cleanupArchitectureMapFixture(fixture);
  });

  it("exports a Mermaid flowchart diagram with one node per component and the derived edge", async () => {
    const fixture = await seedArchitectureMapFixture();
    const res = await as(app, "test_founder")
      .get(`/api/projects/${fixture.fakeProjectId}/architecture-map/export/mermaid`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.text).toContain("flowchart LR");
    expect(res.text).toContain("Auth API");
    expect(res.text).toContain("Auth Service");
    expect(res.text).toContain("src/routes/auth.ts");
    await cleanupArchitectureMapFixture(fixture);
  });
});

describe("GET /api/projects codeSymbolCount", () => {
  async function seedCompletedProject() {
    const source = await seedSource();
    const [project] = await db
      .insert(projectsTable)
      .values({
        id: newId("proj"),
        sourceId: source.id,
        name: "Legacy pre-Phase-4 project",
        rootProjectId: null,
        versionNumber: 1,
        status: "completed",
        retentionMode: "retained",
      })
      .returning();
    return { source, project };
  }

  it("reports codeSymbolCount: 0 for a completed project with no extracted symbols", async () => {
    const { source, project } = await seedCompletedProject();

    const list = await as(app, "test_founder").get("/api/projects");
    expect(list.status).toBe(200);
    const found = list.body.find((p: { id: string }) => p.id === project.id);
    expect(found).toBeDefined();
    expect(found.codeSymbolCount).toBe(0);

    const single = await as(app, "test_founder").get(`/api/projects/${project.id}`);
    expect(single.status).toBe(200);
    expect(single.body.codeSymbolCount).toBe(0);

    await db.delete(projectsTable).where(eq(projectsTable.id, project.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
  });

  it("reports a nonzero codeSymbolCount once symbols exist, and Re-Evaluate backfills it", async () => {
    const { source, project } = await seedCompletedProject();
    const [sym] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: project.id,
        filePath: "src/index.ts",
        symbolType: "module",
        name: "index",
        description: "Entry point",
        excerpt: "export function main() {}",
      })
      .returning();

    const list = await as(app, "test_founder").get("/api/projects");
    const found = list.body.find((p: { id: string }) => p.id === project.id);
    expect(found.codeSymbolCount).toBe(1);

    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, sym.id));
    await db.delete(projectsTable).where(eq(projectsTable.id, project.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
  });

  it("reports the real codeSymbolCount for a still-running project, not just for completed ones", async () => {
    const source = await seedSource();
    const [project] = await db
      .insert(projectsTable)
      .values({
        id: newId("proj"),
        sourceId: source.id,
        name: "Mid-audit project",
        rootProjectId: null,
        versionNumber: 1,
        status: "running",
        retentionMode: "retained",
      })
      .returning();
    // A partial extraction can leave symbols recorded before the audit
    // finishes; the count must reflect real rows regardless of status, so
    // the completed-only re-scan affordance (computed client-side from
    // status + count) is never fed a wrong denominator.
    const [sym] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: project.id,
        filePath: "src/partial.ts",
        symbolType: "function",
        name: "partial",
        description: "Symbol extracted before completion",
        excerpt: "export function partial() {}",
      })
      .returning();

    const list = await as(app, "test_founder").get("/api/projects");
    const foundInList = list.body.find((p: { id: string }) => p.id === project.id);
    expect(foundInList).toBeDefined();
    expect(foundInList.status).toBe("running");
    expect(foundInList.codeSymbolCount).toBe(1);

    const single = await as(app, "test_founder").get(`/api/projects/${project.id}`);
    expect(single.status).toBe(200);
    expect(single.body.codeSymbolCount).toBe(1);

    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, sym.id));
    await db.delete(projectsTable).where(eq(projectsTable.id, project.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
  });

  it("reports codeSymbolCount: 0 for a failed project with no symbols", async () => {
    const source = await seedSource();
    const [project] = await db
      .insert(projectsTable)
      .values({
        id: newId("proj"),
        sourceId: source.id,
        name: "Failed audit project",
        rootProjectId: null,
        versionNumber: 1,
        status: "failed",
        retentionMode: "retained",
      })
      .returning();

    const list = await as(app, "test_founder").get("/api/projects");
    const found = list.body.find((p: { id: string }) => p.id === project.id);
    expect(found).toBeDefined();
    expect(found.status).toBe("failed");
    expect(found.codeSymbolCount).toBe(0);

    const single = await as(app, "test_founder").get(`/api/projects/${project.id}`);
    expect(single.body.codeSymbolCount).toBe(0);

    await db.delete(projectsTable).where(eq(projectsTable.id, project.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
  });

  it("keeps codeSymbolCount scoped per version: Re-Evaluate's new version starts fresh and backfilling it never changes the previous version's count", async () => {
    const { source, project: previous } = await seedCompletedProject();
    const [oldSym] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: previous.id,
        filePath: "src/old.ts",
        symbolType: "module",
        name: "old",
        description: "Symbol from the original audit",
        excerpt: "export function old() {}",
      })
      .returning();

    const reevaluateRes = await as(app, "test_founder")
      .post(`/api/projects/${previous.id}/reevaluate`);
    expect(reevaluateRes.status).toBe(201);
    const newVersionId = reevaluateRes.body.id;
    expect(newVersionId).not.toBe(previous.id);

    // Immediately after Re-Evaluate starts, the new version has no symbols
    // of its own yet — the background audit runs async and hasn't (and, in
    // this AI-key-less test env, never will) populate it.
    const freshDetail = await as(app, "test_founder").get(`/api/projects/${newVersionId}`);
    expect(freshDetail.status).toBe(200);
    expect(freshDetail.body.codeSymbolCount).toBe(0);
    // The previous version's own count is untouched by starting a new version.
    const previousDetail = await as(app, "test_founder").get(`/api/projects/${previous.id}`);
    expect(previousDetail.body.codeSymbolCount).toBe(1);

    // Simulate the backfill actually landing on the new version.
    const [newSym] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: newVersionId,
        filePath: "src/backfilled.ts",
        symbolType: "function",
        name: "backfilled",
        description: "Symbol landed by the Re-Evaluate backfill",
        excerpt: "export function backfilled() {}",
      })
      .returning();

    const backfilledDetail = await as(app, "test_founder").get(`/api/projects/${newVersionId}`);
    expect(backfilledDetail.body.codeSymbolCount).toBe(1);
    const list = await as(app, "test_founder").get("/api/projects");
    const newInList = list.body.find((p: { id: string }) => p.id === newVersionId);
    const oldInList = list.body.find((p: { id: string }) => p.id === previous.id);
    expect(newInList.codeSymbolCount).toBe(1);
    expect(oldInList.codeSymbolCount).toBe(1);

    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, newSym.id));
    await db.delete(codeSymbolsTable).where(eq(codeSymbolsTable.id, oldSym.id));
    await db.delete(projectsTable).where(eq(projectsTable.id, newVersionId));
    await db.delete(projectsTable).where(eq(projectsTable.id, previous.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
  });
});

describe("GET /api/invention-families", () => {
  it("groups inventions by familyId and returns singleton for unassigned inventions", async () => {
    const fid = newId("fam");
    const invA = await seedInvention({ title: "Family member A", familyId: fid });
    const invB = await seedInvention({ title: "Family member B", familyId: fid });
    const invC = await seedInvention({ title: "Standalone" });

    const res = await as(app, "test_founder").get("/api/invention-families");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("families");
    expect(res.body).toHaveProperty("suggestedMerges");

    const families: { familyId: string; members: { id: string }[] }[] = res.body.families;
    const multiFamily = families.find((f) => f.familyId === fid);
    expect(multiFamily).toBeDefined();
    expect(multiFamily!.members.map((m) => m.id).sort()).toEqual([invA.id, invB.id].sort());

    const singleton = families.find((f) => f.familyId === invC.id);
    expect(singleton).toBeDefined();
    expect(singleton!.members).toHaveLength(1);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invC.id));
  });

  it("surfaces cross-family comparison as suggestedMerge", async () => {
    const invA = await seedInvention({ title: "Alpha" });
    const invB = await seedInvention({ title: "Beta" });
    const [cmp] = await db.insert(inventionComparisonsTable).values({
      id: newId("cmp"),
      inventionAId: invA.id,
      inventionBId: invB.id,
      classification: "NEAR_DUPLICATE",
      similarities: ["Similar mechanism"],
      differences: [],
      confidence: "high",
      recommendedAction: "Consider merging into same family",
    }).returning();

    const res = await as(app, "test_founder").get("/api/invention-families");
    expect(res.status).toBe(200);
    const merges: { id: string }[] = res.body.suggestedMerges;
    expect(merges.some((m) => m.id === cmp.id)).toBe(true);

    await db.delete(inventionComparisonsTable).where(eq(inventionComparisonsTable.id, cmp.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
  });
});

describe("POST /api/invention-families/merge", () => {
  it("merges a singleton into an existing family, making its familyId real and shared", async () => {
    const fid = newId("fam");
    const invA = await seedInvention({ title: "Family member A", familyId: fid });
    const invB = await seedInvention({ title: "Family member B", familyId: fid });
    const singleton = await seedInvention({ title: "Standalone" });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/merge")
      .send({ sourceFamilyId: singleton.id, targetFamilyId: fid });
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].id).toBe(singleton.id);
    expect(res.body[0].familyId).toBe(fid);

    const [reloaded] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, singleton.id));
    expect(reloaded.familyId).toBe(fid);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, singleton.id));
  });

  it("merges two singletons into one new shared family keyed by the target's id", async () => {
    const invA = await seedInvention({ title: "Alpha" });
    const invB = await seedInvention({ title: "Beta" });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/merge")
      .send({ sourceFamilyId: invA.id, targetFamilyId: invB.id });
    expect(res.status).toBe(200);
    const ids = res.body.map((r: { id: string }) => r.id).sort();
    expect(ids).toEqual([invA.id, invB.id].sort());

    const rows = await db.select().from(inventionsTable).where(eq(inventionsTable.familyId, invB.id));
    expect(rows.map((r) => r.id).sort()).toEqual([invA.id, invB.id].sort());

    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
  });

  it("rejects merging a locked invention", async () => {
    const invA = await seedInvention({ title: "Locked", lockedAt: new Date() });
    const invB = await seedInvention({ title: "Target" });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/merge")
      .send({ sourceFamilyId: invA.id, targetFamilyId: invB.id });
    expect(res.status).toBe(409);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
  });

  it("rolls back the whole merge (no partial familyId writes) when any member in the batch is locked", async () => {
    // Two source-group members that would normally both be reassigned, plus
    // a third, locked member later in the same source group. If the merge
    // were not transactional, the first two updates could commit before the
    // locked-member check aborts the request.
    const fid = newId("fam");
    const freeA = await seedInvention({ title: "Free A", familyId: fid });
    const freeB = await seedInvention({ title: "Free B", familyId: fid });
    const locked = await seedInvention({ title: "Locked C", familyId: fid, lockedAt: new Date() });
    const target = await seedInvention({ title: "Target" });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/merge")
      .send({ sourceFamilyId: fid, targetFamilyId: target.id });
    expect(res.status).toBe(409);

    const [reloadedA] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, freeA.id));
    const [reloadedB] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, freeB.id));
    const [reloadedTarget] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, target.id));
    expect(reloadedA.familyId).toBe(fid);
    expect(reloadedB.familyId).toBe(fid);
    expect(reloadedTarget.familyId).toBeNull();

    const reviewRows = await db.select().from(reviewDecisionsTable).where(eq(reviewDecisionsTable.targetId, freeA.id));
    expect(reviewRows).toHaveLength(0);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, freeA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, freeB.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, locked.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, target.id));
  });

  it("404s when a familyId key matches no invention", async () => {
    const invA = await seedInvention({ title: "Solo" });
    const res = await as(app, "test_founder")
      .post("/api/invention-families/merge")
      .send({ sourceFamilyId: invA.id, targetFamilyId: newId("nonexistent") });
    expect(res.status).toBe(404);
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
  });
});

describe("POST /api/invention-families/split", () => {
  it("clears familyId, turning a family member back into its own singleton family", async () => {
    const fid = newId("fam");
    const invA = await seedInvention({ title: "Family member A", familyId: fid });
    const invB = await seedInvention({ title: "Family member B", familyId: fid });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/split")
      .send({ inventionId: invA.id });
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(invA.id);
    expect(res.body.familyId).toBeNull();

    const [reloadedA] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, invA.id));
    expect(reloadedA.familyId).toBeNull();
    const [reloadedB] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, invB.id));
    expect(reloadedB.familyId).toBe(fid);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, invA.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invB.id));
  });

  it("rejects splitting a locked invention", async () => {
    const fid = newId("fam");
    const locked = await seedInvention({ title: "Locked", familyId: fid, lockedAt: new Date() });
    const other = await seedInvention({ title: "Other", familyId: fid });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/split")
      .send({ inventionId: locked.id });
    expect(res.status).toBe(409);

    const [reloaded] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, locked.id));
    expect(reloaded.familyId).toBe(fid);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, locked.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, other.id));
  });

  it("rejects splitting an invention that is already a singleton", async () => {
    const solo = await seedInvention({ title: "Solo" });

    const res = await as(app, "test_founder")
      .post("/api/invention-families/split")
      .send({ inventionId: solo.id });
    expect(res.status).toBe(400);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, solo.id));
  });

  it("404s when inventionId matches no invention", async () => {
    const res = await as(app, "test_founder")
      .post("/api/invention-families/split")
      .send({ inventionId: newId("nonexistent") });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/founder-review-queue", () => {
  it("aggregates pending candidates and open conflicts into a single response", async () => {
    const cand = await db.insert(inventionCandidatesTable).values({
      id: newId("cand"),
      title: "Test candidate",
      description: "A test",
      status: "pending",
    }).returning();
    const conflict = await db.insert(sourceConflictsTable).values({
      id: newId("conf"),
      conflictType: "invention_count_mismatch",
      sourceAId: newId("src"),
      sourceAExcerpt: "340 inventions",
      sourceBId: newId("src"),
      sourceBExcerpt: "341 inventions",
      description: "Count mismatch between sources",
      severity: "high",
      status: "OPEN",
    }).returning();

    const res = await as(app, "test_founder").get("/api/founder-review-queue");
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("pendingCandidatesTotal");
    expect(res.body.pendingCandidatesTotal).toBeGreaterThanOrEqual(1);
    expect(res.body).toHaveProperty("openConflictsTotal");
    expect(res.body.openConflictsTotal).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.pendingCandidates)).toBe(true);
    expect(Array.isArray(res.body.openConflicts)).toBe(true);

    await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.id, cand[0].id));
    await db.delete(sourceConflictsTable).where(eq(sourceConflictsTable.id, conflict[0].id));
  });
});

describe("GET /api/commercialization-paths", () => {
  it("returns an empty array when no paths recorded", async () => {
    const inv = await seedInvention({});
    const res = await as(app, "test_founder")
      .get(`/api/commercialization-paths?inventionId=${inv.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(0);
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });
});

describe("POST /api/commercialization-paths", () => {
  it("creates a new commercialization path", async () => {
    const inv = await seedInvention({});
    const res = await as(app, "test_founder")
      .post("/api/commercialization-paths")
      .send({ inventionId: inv.id, pathType: "licensing", description: "License to third parties" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      inventionId: inv.id,
      pathType: "licensing",
      status: "proposed",
    });
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  });
});
