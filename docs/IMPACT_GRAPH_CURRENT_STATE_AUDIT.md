# Impact/Dependency Graph — Current-State Audit

Written before any implementation, per the build prompt's Section 1. Every
claim below is a direct reading of `lib/db/src/schema/*.ts` and the API
server routes, not a guess.

## 1. A generic graph table already exists

`entity_links` (`lib/db/src/schema/knowledgeGraph.ts:112`) is a typed,
generic, evidence-linked graph edge table with almost every column the
build prompt asks for already present:

| Required column | Existing column | Notes |
|---|---|---|
| immutable edge ID | `id` | ✅ |
| source/target entity type + ID | `sourceType`/`sourceId`/`targetType`/`targetId` | ✅ |
| relationship type | `relation` | ✅, 28-value enum (`GRAPH_RELATIONSHIP_TYPES`) |
| confidence | `confidence` | ✅ |
| evidence IDs | `supportingEvidenceIds` | ✅ |
| citation IDs | `citationIds` | ✅ |
| active/inactive state | `active` | ✅ |
| created date | `createdAt` | ✅ |
| review status | `reviewStatus` | ✅ |
| analysis version | `version` (int, edge-level revision) | Partial — was a generic revision counter, not a project-analysis version |
| project ID / source-version context | — | **Missing** |
| extraction method | — | **Missing** |
| invalidated date | — | **Missing** |

This session added the three missing columns (`projectId`,
`extractionMethod`, `analysisVersion` as a text tag distinct from the
existing integer `version`, `invalidatedAt`) directly to `entity_links`
rather than creating a second table — see Section 2 below for why a
parallel graph is a real risk here.

`entity_links` already has real read/write routes at
`artifacts/api-server/src/routes/knowledgeGraph.ts` and is read by
`artifacts/api-server/src/routes/portfolioReconciliation.ts:54`.

## 2. Relationships already represented, by kind

**Proper foreign keys / join tables (no backfill needed, no `entity_links`
mirror created — reading these directly avoids a second source of truth):**

- `code_symbols.projectId` → project (codeIntelligence.ts:37)
- `invention_candidates.projectId`/`sourceId` → project/source (inventions.ts:86-87)
- `invention_candidates.similarInventionIds` → invention (array, see "denormalized" below — this one IS backfilled since it's array-only)
- `evidence_items.inventionId` / `evidence_items.candidateId` / `evidence_items.sourceId` → invention/candidate/source (evidence.ts:11-15) — a proper FK, contrary to what might be assumed from the "evidence is usually JSON" pattern elsewhere
- `contribution_invention_links` — a real many-to-many join table between `research_contributions` and `inventions` (researchDna.ts:74)
- `technical_mechanisms.inventionId` → invention (researchDna.ts:87)
- `commercialization_readiness.inventionId` → invention (researchDna.ts:136)
- `publication_candidates.contributionId` → research_contribution (academicPlans.ts:22)
- `inventions.createdFromCandidateId` / `inventions.familyId` (inventions.ts:51,56)
- `projects.previousVersionId` (version lineage)

**Relationships stored only inside a JSON/text[] column (no join table, no
FK — these are what `backfillProjectImpactGraph` turns into real
`entity_links` edges this session):**

- `architecture_components.evidenceSymbolIds: text[]` → code_symbols (codeIntelligence.ts:74)
- `technical_mechanisms.evidenceIds: text[]` → evidence_items (researchDna.ts:91)
- `invention_candidates.similarInventionIds: text[]` → inventions (inventions.ts:91) — nearest-match ids, pre-review
- `research_contributions.evidenceIds: text[]` → evidence_items (researchDna.ts:55)
- `publication_candidates.evidenceIds: text[]` / `supportingInventionIds: text[]` (academicPlans.ts:25-26)
- `dissertation_plans.chapters: jsonb` embeds `contributionIds`/`inventionIds` per chapter, but chapters are not separate rows — there is no addressable chapter entity id to link from/to, only the whole `dissertation_plans` row. **Not backfilled this session** (see Section 4).

**Relationships that do not exist in any form — genuinely missing, not
merely denormalized:**

- `architecture_components` → `technical_mechanisms`: no FK, no id array,
  no join table anywhere. `technical_mechanisms` only has `architectureNotes`
  (free text) and `inventionId`. There is currently no way to compute "which
  mechanisms does this architecture component affect" without inventing
  data. This is the single biggest gap in the requested File → Symbol →
  Architecture → Mechanism → ... chain.
- `invention_candidates` → `technical_mechanisms`: not linked anywhere.

## 3. Risks of a second, parallel graph

The build prompt itself asks to check for this risk, and it is real here:
several of the relationships above are already normalized (FK or join
table). Mirroring them into `entity_links` as well would produce two
places that can drift — e.g. a `contribution_invention_links` row deleted
without also deactivating its `entity_links` mirror. This audit's backfill
therefore **only** creates `entity_links` edges for relationships that
have no other persisted form today (the JSON/array-only list above); the
impact-propagation engine reads the proper FK/join tables directly for
everything else. Full rationale and the list of exactly which relations
were and weren't backfilled is in `docs/IMPACT_DEPENDENCY_GRAPH_REPORT.md`.

## 4. Data that must be backfilled

Every project/candidate/mechanism/contribution/publication row that
existed before this session has denormalized ids in the columns listed in
Section 2 but no corresponding `entity_links` edges. `backfillProjectImpactGraph(projectId)`
(idempotent, safe to re-run) converts a given project's rows; it is also
now called automatically at the end of every `runProjectAudit` and
`runReEvaluate` run, so new runs never need a manual backfill.

## 5. Roles already implemented

`artifacts/api-server/src/middlewares/requireRole.ts` and `testAuth.ts`
already define: `FOUNDER`, `ADMIN`, `RESEARCH_REVIEWER`, `PATENT_REVIEWER`,
`ACADEMIC_REVIEWER`, `CONTRIBUTOR`, `VIEWER`. No new role constants were
needed or added this session (no new founder-only actions were built —
see the deferred-scope section of the final report).
