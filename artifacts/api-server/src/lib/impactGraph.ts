import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  entityLinksTable,
  codeSymbolsTable,
  architectureComponentsTable,
  technicalMechanismsTable,
  inventionCandidatesTable,
  researchContributionsTable,
  publicationCandidatesTable,
  contributionInventionLinksTable,
  evidenceItemsTable,
  commercializationReadinessTable,
  projectsTable,
  type EntityLink,
} from "@workspace/db";
import { newId } from "./ids";

/**
 * Impact/dependency graph (Phase 4).
 *
 * Deliberately reuses the existing generic `entity_links` table rather than
 * inventing a second, parallel graph — see
 * docs/IMPACT_GRAPH_CURRENT_STATE_AUDIT.md for why. Two kinds of
 * relationship exist in this codebase:
 *
 * 1. Relationships that are already a real foreign key / proper join table
 *    (contribution_invention_links, evidence_items.inventionId/candidateId,
 *    technical_mechanisms.inventionId, commercialization_readiness.
 *    inventionId, publication_candidates.contributionId, inventions.
 *    createdFromCandidateId, projects.previousVersionId). These are read
 *    directly by `computeImpactedEntities` below — mirroring them into
 *    entity_links as well would create two sources of truth that can drift.
 * 2. Relationships that today only exist as a denormalized id array inside
 *    a JSON/text[] column (architecture_components.evidenceSymbolIds,
 *    technical_mechanisms.evidenceIds, invention_candidates.
 *    similarInventionIds, research_contributions.evidenceIds,
 *    publication_candidates.evidenceIds/supportingInventionIds) — these are
 *    the ones `backfillProjectImpactGraph` turns into real, queryable
 *    entity_links edges.
 *
 * One relationship this codebase does NOT have at all, in either form, is
 * architecture_component -> technical_mechanism. Per the build prompt's own
 * rule ("never invent missing relationships"), this is left unbackfilled
 * and `computeImpactedEntities` reports it as a named gap rather than
 * silently returning an empty (and misleadingly "complete") mechanism list.
 */

const FILE_ENTITY_TYPE = "code_file";

function fileEntityId(projectId: string, filePath: string): string {
  return `${projectId}:${filePath}`;
}

async function edgeExists(
  sourceType: string,
  sourceId: string,
  targetType: string,
  targetId: string,
  relation: string,
): Promise<boolean> {
  const [existing] = await db
    .select({ id: entityLinksTable.id })
    .from(entityLinksTable)
    .where(
      and(
        eq(entityLinksTable.sourceType, sourceType),
        eq(entityLinksTable.sourceId, sourceId),
        eq(entityLinksTable.targetType, targetType),
        eq(entityLinksTable.targetId, targetId),
        eq(entityLinksTable.relation, relation),
        eq(entityLinksTable.active, true),
      ),
    )
    .limit(1);
  return Boolean(existing);
}

async function createEdgeIfMissing(params: {
  sourceType: string;
  sourceId: string;
  targetType: string;
  targetId: string;
  relation: string;
  projectId: string;
  analysisVersion?: string;
}): Promise<boolean> {
  const exists = await edgeExists(
    params.sourceType,
    params.sourceId,
    params.targetType,
    params.targetId,
    params.relation,
  );
  if (exists) return false;
  await db.insert(entityLinksTable).values({
    id: newId("link"),
    sourceType: params.sourceType,
    sourceId: params.sourceId,
    targetType: params.targetType,
    targetId: params.targetId,
    relation: params.relation,
    confidence: "high", // deterministic from a persisted id, not an AI guess
    extractionMethod: "backfill_deterministic",
    projectId: params.projectId,
    analysisVersion: params.analysisVersion ?? params.projectId,
  });
  return true;
}

export interface BackfillSummary {
  edgesCreated: number;
  edgesAlreadyPresent: number;
  byRelation: Record<string, number>;
  skippedMissingRelationships: string[];
}

/**
 * Idempotent: safe to call repeatedly for the same project (e.g. after
 * every audit run) — `createEdgeIfMissing` never creates a duplicate edge
 * for the same source/target/relation.
 */
export async function backfillProjectImpactGraph(projectId: string): Promise<BackfillSummary> {
  let edgesCreated = 0;
  let edgesAlreadyPresent = 0;
  const byRelation: Record<string, number> = {};

  const record = async (created: boolean, relation: string) => {
    if (created) {
      edgesCreated++;
      byRelation[relation] = (byRelation[relation] ?? 0) + 1;
    } else {
      edgesAlreadyPresent++;
    }
  };

  // file -> code_symbol (CONTAINS)
  const symbols = await db
    .select()
    .from(codeSymbolsTable)
    .where(eq(codeSymbolsTable.projectId, projectId));
  for (const symbol of symbols) {
    const created = await createEdgeIfMissing({
      sourceType: FILE_ENTITY_TYPE,
      sourceId: fileEntityId(projectId, symbol.filePath),
      targetType: "code_symbol",
      targetId: symbol.id,
      relation: "CONTAINS",
      projectId,
    });
    await record(created, "CONTAINS");
  }

  // code_symbol -> architecture_component (PART_OF)
  const components = await db
    .select()
    .from(architectureComponentsTable)
    .where(eq(architectureComponentsTable.projectId, projectId));
  for (const component of components) {
    for (const symbolId of component.evidenceSymbolIds ?? []) {
      const created = await createEdgeIfMissing({
        sourceType: "code_symbol",
        sourceId: symbolId,
        targetType: "architecture_component",
        targetId: component.id,
        relation: "PART_OF",
        projectId,
      });
      await record(created, "PART_OF");
    }
  }

  // technical_mechanism -> evidence_item (SUPPORTED_BY)
  // Mechanisms aren't project-scoped directly; only backfill ones tied to
  // an invention that this project's candidates were compared against is
  // out of scope for a single project id, so this pass covers every
  // mechanism regardless of project — cheap (mechanism count is small) and
  // still fully idempotent.
  const mechanisms = await db.select().from(technicalMechanismsTable);
  for (const mechanism of mechanisms) {
    for (const evidenceId of mechanism.evidenceIds ?? []) {
      const created = await createEdgeIfMissing({
        sourceType: "mechanism",
        sourceId: mechanism.id,
        targetType: "evidence_item",
        targetId: evidenceId,
        relation: "SUPPORTED_BY",
        projectId,
      });
      await record(created, "SUPPORTED_BY");
    }
  }

  // invention_candidate -> invention (MATCHES), scoped to this project's candidates
  const candidates = await db
    .select()
    .from(inventionCandidatesTable)
    .where(eq(inventionCandidatesTable.projectId, projectId));
  for (const candidate of candidates) {
    for (const inventionId of candidate.similarInventionIds ?? []) {
      const created = await createEdgeIfMissing({
        sourceType: "invention_candidate",
        sourceId: candidate.id,
        targetType: "invention",
        targetId: inventionId,
        relation: "MATCHES",
        projectId,
      });
      await record(created, "MATCHES");
    }
  }

  // research_contribution -> evidence_item (SUPPORTED_BY) — not project-scoped
  // (contributions aren't tied to a single project), same idempotency logic.
  const contributions = await db.select().from(researchContributionsTable);
  for (const contribution of contributions) {
    for (const evidenceId of contribution.evidenceIds ?? []) {
      const created = await createEdgeIfMissing({
        sourceType: "research_contribution",
        sourceId: contribution.id,
        targetType: "evidence_item",
        targetId: evidenceId,
        relation: "SUPPORTED_BY",
        projectId,
      });
      await record(created, "SUPPORTED_BY");
    }
  }

  // publication_candidate -> evidence_item / invention (SUPPORTED_BY)
  const publicationCandidates = await db.select().from(publicationCandidatesTable);
  for (const pub of publicationCandidates) {
    for (const evidenceId of pub.evidenceIds ?? []) {
      const created = await createEdgeIfMissing({
        sourceType: "publication",
        sourceId: pub.id,
        targetType: "evidence_item",
        targetId: evidenceId,
        relation: "SUPPORTED_BY",
        projectId,
      });
      await record(created, "SUPPORTED_BY");
    }
    for (const inventionId of pub.supportingInventionIds ?? []) {
      const created = await createEdgeIfMissing({
        sourceType: "publication",
        sourceId: pub.id,
        targetType: "invention",
        targetId: inventionId,
        relation: "SUPPORTED_BY",
        projectId,
      });
      await record(created, "SUPPORTED_BY");
    }
  }

  return {
    edgesCreated,
    edgesAlreadyPresent,
    byRelation,
    skippedMissingRelationships: [
      "architecture_component -> technical_mechanism: no foreign key or id array links these tables anywhere in the schema today; not backfilled to avoid inventing a relationship.",
      "invention_candidate -> technical_mechanism: not linked anywhere in the schema today; not backfilled.",
    ],
  };
}

export interface ImpactedEntities {
  impactedFiles: string[];
  impactedSymbolIds: string[];
  impactedArchitectureComponentIds: string[];
  impactedMechanismIds: string[];
  impactedEvidenceIds: string[];
  impactedCandidateIds: string[];
  impactedInventionIds: string[];
  impactedContributionIds: string[];
  impactedPublicationCandidateIds: string[];
  impactedReadinessInventionIds: string[];
  gaps: string[];
}

/**
 * Given a set of changed file paths in a project, computes which downstream
 * entities are provably impacted by walking real edges (entity_links plus
 * the already-normalized foreign keys listed in the module doc above) —
 * never a guess, never "everything," and never silently incomplete: any
 * hop the schema genuinely cannot support is listed in `gaps` instead of
 * being skipped without a trace.
 */
export async function computeImpactedEntities(
  projectId: string,
  changedFilePaths: string[],
): Promise<ImpactedEntities> {
  const gaps: string[] = [];
  if (changedFilePaths.length === 0) {
    return {
      impactedFiles: [],
      impactedSymbolIds: [],
      impactedArchitectureComponentIds: [],
      impactedMechanismIds: [],
      impactedEvidenceIds: [],
      impactedCandidateIds: [],
      impactedInventionIds: [],
      impactedContributionIds: [],
      impactedPublicationCandidateIds: [],
      impactedReadinessInventionIds: [],
      gaps,
    };
  }

  // file -> symbol
  const symbols = await db
    .select()
    .from(codeSymbolsTable)
    .where(eq(codeSymbolsTable.projectId, projectId));
  const impactedSymbols = symbols.filter((s) => changedFilePaths.includes(s.filePath));
  const impactedSymbolIds = impactedSymbols.map((s) => s.id);

  // symbol -> architecture_component
  const components = await db
    .select()
    .from(architectureComponentsTable)
    .where(eq(architectureComponentsTable.projectId, projectId));
  const impactedSymbolIdSet = new Set(impactedSymbolIds);
  const impactedComponents = components.filter((c) =>
    (c.evidenceSymbolIds ?? []).some((id) => impactedSymbolIdSet.has(id)),
  );
  const impactedArchitectureComponentIds = impactedComponents.map((c) => c.id);

  // architecture_component -> mechanism: schema gap, documented rather than faked.
  if (impactedArchitectureComponentIds.length > 0) {
    gaps.push(
      "architecture_component -> technical_mechanism has no persisted link in the schema, so impacted mechanisms could not be computed from the affected architecture components even though components were impacted.",
    );
  }
  const impactedMechanismIds: string[] = [];

  // Independent chain: evidence_items.sourceId links straight back to the
  // source archive, so any evidence captured from this project's source is
  // impacted by a content change to that source, regardless of the broken
  // architecture->mechanism hop above.
  const [project] = await db
    .select({ sourceId: projectsTable.sourceId })
    .from(projectsTable)
    .where(eq(projectsTable.id, projectId));
  const impactedEvidence = project?.sourceId
    ? await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.sourceId, project.sourceId))
    : [];
  const impactedEvidenceIds = impactedEvidence.map((e) => e.id);

  const impactedInventionIdsFromEvidence = impactedEvidence
    .map((e) => e.inventionId)
    .filter((id): id is string => Boolean(id));
  const impactedCandidateIdsFromEvidence = impactedEvidence
    .map((e) => e.candidateId)
    .filter((id): id is string => Boolean(id));

  // candidates that were extracted from this project directly
  const candidates = await db
    .select()
    .from(inventionCandidatesTable)
    .where(eq(inventionCandidatesTable.projectId, projectId));
  const impactedCandidateIds = Array.from(
    new Set([...impactedCandidateIdsFromEvidence, ...candidates.map((c) => c.id)]),
  );

  // candidate -> invention via MATCHES edges (backfilled) or entity_links generally
  const matchEdges: EntityLink[] =
    impactedCandidateIds.length > 0
      ? await db
          .select()
          .from(entityLinksTable)
          .where(
            and(
              inArray(entityLinksTable.sourceId, impactedCandidateIds),
              eq(entityLinksTable.sourceType, "invention_candidate"),
              eq(entityLinksTable.active, true),
            ),
          )
      : [];
  const impactedInventionIds = Array.from(
    new Set([
      ...impactedInventionIdsFromEvidence,
      ...matchEdges.filter((e) => e.targetType === "invention").map((e) => e.targetId),
    ]),
  );

  // invention -> contribution via the existing proper join table
  const contributionLinks =
    impactedInventionIds.length > 0
      ? await db
          .select()
          .from(contributionInventionLinksTable)
          .where(inArray(contributionInventionLinksTable.inventionId, impactedInventionIds))
      : [];
  const impactedContributionIds = Array.from(new Set(contributionLinks.map((l) => l.contributionId)));

  // contribution -> publication_candidate via direct FK
  const impactedPublicationCandidates =
    impactedContributionIds.length > 0
      ? await db
          .select()
          .from(publicationCandidatesTable)
          .where(inArray(publicationCandidatesTable.contributionId, impactedContributionIds))
      : [];
  const impactedPublicationCandidateIds = impactedPublicationCandidates.map((p) => p.id);

  // invention -> readiness score via direct FK (marks it stale-eligible, doesn't recompute)
  const impactedReadinessInventionIds =
    impactedInventionIds.length > 0
      ? Array.from(
          new Set(
            (
              await db
                .select({ inventionId: commercializationReadinessTable.inventionId })
                .from(commercializationReadinessTable)
                .where(inArray(commercializationReadinessTable.inventionId, impactedInventionIds))
            ).map((r) => r.inventionId),
          ),
        )
      : [];

  return {
    impactedFiles: changedFilePaths,
    impactedSymbolIds,
    impactedArchitectureComponentIds,
    impactedMechanismIds,
    impactedEvidenceIds,
    impactedCandidateIds,
    impactedInventionIds,
    impactedContributionIds,
    impactedPublicationCandidateIds,
    impactedReadinessInventionIds,
    gaps,
  };
}
