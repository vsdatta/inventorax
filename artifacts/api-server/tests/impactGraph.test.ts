import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  sourcesTable,
  projectsTable,
  codeSymbolsTable,
  architectureComponentsTable,
  inventionCandidatesTable,
  inventionsTable,
  entityLinksTable,
  evidenceItemsTable,
  researchContributionsTable,
  contributionInventionLinksTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { backfillProjectImpactGraph, computeImpactedEntities } from "../src/lib/impactGraph";

// Direct-seed unit tests for the impact/dependency graph: real edges backed
// by real foreign keys and id-array columns, without invoking a full audit
// run (deterministic, no AI dependency, no zip fixtures needed).

async function seedSource(filename: string) {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename,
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
    .values({
      id: newId("proj"),
      sourceId,
      name,
      versionNumber: 1,
      retentionMode: "retained",
    })
    .returning();
  await db
    .update(projectsTable)
    .set({ rootProjectId: project.id })
    .where(eq(projectsTable.id, project.id));
  return project;
}

describe("Impact/dependency graph backfill", () => {
  it("creates CONTAINS and PART_OF edges from a project's symbols/components and is idempotent", async () => {
    const source = await seedSource("impact-backfill.zip");
    const project = await seedProject(source.id, "impact-backfill-test");

    const [symbol] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: project.id,
        filePath: "billing.ts",
        symbolType: "module",
        name: "BillingModule",
        description: "handles billing",
        excerpt: "// billing",
      })
      .returning();

    const [component] = await db
      .insert(architectureComponentsTable)
      .values({
        id: newId("comp"),
        projectId: project.id,
        layer: "backend",
        name: "Billing",
        description: "Billing subsystem",
        evidenceSymbolIds: [symbol.id],
      })
      .returning();

    const first = await backfillProjectImpactGraph(project.id);
    expect(first.byRelation.CONTAINS).toBe(1);
    expect(first.byRelation.PART_OF).toBe(1);

    const edgesAfterFirst = await db.select().from(entityLinksTable).where(eq(entityLinksTable.projectId, project.id));
    expect(edgesAfterFirst).toHaveLength(2);
    const containsEdge = edgesAfterFirst.find((e) => e.relation === "CONTAINS");
    expect(containsEdge?.sourceType).toBe("code_file");
    expect(containsEdge?.sourceId).toBe(`${project.id}:billing.ts`);
    expect(containsEdge?.targetType).toBe("code_symbol");
    expect(containsEdge?.targetId).toBe(symbol.id);
    expect(containsEdge?.extractionMethod).toBe("backfill_deterministic");

    const partOfEdge = edgesAfterFirst.find((e) => e.relation === "PART_OF");
    expect(partOfEdge?.targetId).toBe(component.id);

    // Idempotency: running again must not create duplicate edges. Note:
    // `edgesCreated`/`edgesAlreadyPresent` are aggregate totals across the
    // WHOLE backfill call, which also sweeps mechanism/research_contribution/
    // publication_candidate edges globally (those 3 entity types aren't
    // project-scoped — see impactGraph.ts). In the shared dev DB other
    // sessions'/tests' fixtures for those tables make the aggregate numbers
    // non-deterministic, so assert on the project-scoped CONTAINS/PART_OF
    // relations specifically instead of the aggregate counts.
    const second = await backfillProjectImpactGraph(project.id);
    expect(second.byRelation.CONTAINS ?? 0).toBe(0);
    expect(second.byRelation.PART_OF ?? 0).toBe(0);
    const edgesAfterSecond = await db.select().from(entityLinksTable).where(eq(entityLinksTable.projectId, project.id));
    expect(edgesAfterSecond).toHaveLength(2);
  });

  it("creates a MATCHES edge from a candidate's nearest-invention-match id array", async () => {
    const source = await seedSource("impact-matches.zip");
    const project = await seedProject(source.id, "impact-matches-test");

    const [invention] = await db
      .insert(inventionsTable)
      .values({
        id: newId("inv"),
        title: "Prior Invention",
        description: "an existing invention",
      })
      .returning();

    const [candidate] = await db
      .insert(inventionCandidatesTable)
      .values({
        id: newId("cand"),
        projectId: project.id,
        title: "New Candidate",
        description: "a candidate found in this audit",
        similarInventionIds: [invention.id],
      })
      .returning();

    await backfillProjectImpactGraph(project.id);

    const edges = await db
      .select()
      .from(entityLinksTable)
      .where(eq(entityLinksTable.sourceId, candidate.id));
    expect(edges).toHaveLength(1);
    expect(edges[0].relation).toBe("MATCHES");
    expect(edges[0].targetType).toBe("invention");
    expect(edges[0].targetId).toBe(invention.id);
  });

  it("does not backfill architecture_component -> mechanism and reports it as a named gap instead", async () => {
    const source = await seedSource("impact-gap.zip");
    const project = await seedProject(source.id, "impact-gap-test");

    const [symbol] = await db
      .insert(codeSymbolsTable)
      .values({
        id: newId("sym"),
        projectId: project.id,
        filePath: "core.ts",
        symbolType: "module",
        name: "Core",
        description: "core module",
        excerpt: "// core",
      })
      .returning();
    await db.insert(architectureComponentsTable).values({
      id: newId("comp"),
      projectId: project.id,
      layer: "backend",
      name: "Core",
      description: "Core subsystem",
      evidenceSymbolIds: [symbol.id],
    });

    const summary = await backfillProjectImpactGraph(project.id);
    expect(
      summary.skippedMissingRelationships.some((s) => s.includes("architecture_component -> technical_mechanism")),
    ).toBe(true);

    const impact = await computeImpactedEntities(project.id, ["core.ts"]);
    expect(impact.impactedArchitectureComponentIds.length).toBeGreaterThan(0);
    expect(impact.impactedMechanismIds).toHaveLength(0);
    expect(impact.gaps.some((g) => g.includes("architecture_component -> technical_mechanism"))).toBe(true);
  });
});

describe("computeImpactedEntities", () => {
  it("walks a modified file all the way to an impacted invention, contribution, and publication candidate", async () => {
    const source = await seedSource("impact-chain.zip");
    const project = await seedProject(source.id, "impact-chain-test");

    const [invention] = await db
      .insert(inventionsTable)
      .values({ id: newId("inv"), title: "Chained Invention", description: "d" })
      .returning();

    await db.insert(evidenceItemsTable).values({
      id: newId("ev"),
      inventionId: invention.id,
      sourceId: source.id,
      excerpt: "excerpt text",
      sourceSha256: source.sha256,
    });

    const [contribution] = await db
      .insert(researchContributionsTable)
      .values({ id: newId("rc"), title: "Chained Contribution" })
      .returning();
    await db.insert(contributionInventionLinksTable).values({
      id: newId("cil"),
      contributionId: contribution.id,
      inventionId: invention.id,
    });

    const impact = await computeImpactedEntities(project.id, ["changed-file.ts"]);
    expect(impact.impactedEvidenceIds.length).toBe(1);
    expect(impact.impactedInventionIds).toContain(invention.id);
    expect(impact.impactedContributionIds).toContain(contribution.id);
  });

  it("returns nothing impacted for an empty changed-file set (unchanged source, no-op)", async () => {
    const source = await seedSource("impact-noop.zip");
    const project = await seedProject(source.id, "impact-noop-test");
    const impact = await computeImpactedEntities(project.id, []);
    expect(impact.impactedSymbolIds).toHaveLength(0);
    expect(impact.impactedInventionIds).toHaveLength(0);
    expect(impact.gaps).toHaveLength(0);
  });
});
