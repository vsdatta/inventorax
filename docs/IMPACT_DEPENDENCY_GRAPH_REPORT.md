# Impact/Dependency Graph — Build Report

## Scope decision

The build prompt's 14 sections describe a multi-week program: a full
graph schema, propagation engine, invalidation state machine, status
overlay, 8 new founder actions with role enforcement, a dashboard panel,
formal performance instrumentation, and Playwright E2E across all of it.
Consistent with this project's established practice, this session audited
the existing infrastructure first and shipped the single highest-value,
safely verifiable slice — the foundational graph and a real (if partially
gapped) impact-propagation query — rather than attempting all sections at
once. Every deferred section is listed at the end with a reason.

## 1. Current-state audit

See `docs/IMPACT_GRAPH_CURRENT_STATE_AUDIT.md`. Headline finding: a
generic graph table (`entity_links`) already existed with almost every
column the prompt asks for, and several of the requested relationships
(evidence→invention/candidate, mechanism→invention, contribution↔invention,
readiness→invention, publication→contribution) are already real foreign
keys or join tables, not JSON. The genuinely new work was narrower than
the prompt implies: extend `entity_links` with a few columns, backfill the
relationships that were JSON-array-only, and write a propagation query
that reads across both.

## 2. Graph schema (extended, not replaced)

`entity_links` (`lib/db/src/schema/knowledgeGraph.ts`) gained four columns:
`projectId`, `extractionMethod` (`manual|ai_extracted|backfill_deterministic`),
`analysisVersion`, `invalidatedAt`. No new table was created.

`KNOWLEDGE_GRAPH_ENTITY_TYPES` gained one new node type:
`architecture_component` (it had no node type of its own before, despite
being a load-bearing hop in the requested chain).

## 3. Relationship taxonomy

`GRAPH_RELATIONSHIP_TYPES` gained exactly two new values: `CONTAINS` and
`MATCHES`. Every other relation the prompt lists maps onto an existing
value (`EVIDENCES`/`VALIDATES`/`CONTRADICTS` → `SUPPORTED_BY`/`VALIDATED_BY`/
`CONTRADICTED_BY`; `SUBCOMPONENT_OF` → `PART_OF`; `CITED_BY` → `CITED_IN`;
`DESCRIBED_IN` already existed verbatim; `COMMERCIALIZES`/`GENERATES` →
`COMMERCIALIZED_BY`/`GENERATED_FROM`). `AFFECTS`/`IMPACTS` were deliberately
**not** added as a persisted relation — impact is computed at query time by
`computeImpactedEntities`, not stored as an edge, so it can never go stale
independently of the data it's derived from.

Duplicate-edge prevention: `createEdgeIfMissing` (in `lib/impactGraph.ts`)
checks for an existing active edge with the same
source/target/relation before inserting — verified by the idempotency test
below (running backfill twice on the same project creates zero new edges
the second time).

## 4. Backfill results

`backfillProjectImpactGraph(projectId)` — idempotent, now called
automatically at the end of every `runProjectAudit` and `runReEvaluate`
run (no manual step required going forward). It converts these JSON/array
columns into real edges:

- `architecture_components.evidenceSymbolIds` → `code_symbol PART_OF architecture_component`
- `code_symbols` (grouped by file path) → `code_file CONTAINS code_symbol`
- `technical_mechanisms.evidenceIds` → `mechanism SUPPORTED_BY evidence_item`
- `invention_candidates.similarInventionIds` → `invention_candidate MATCHES invention`
- `research_contributions.evidenceIds` → `research_contribution SUPPORTED_BY evidence_item`
- `publication_candidates.evidenceIds`/`supportingInventionIds` → `publication SUPPORTED_BY evidence_item`/`invention`

Every backfilled edge is tagged `extractionMethod: "backfill_deterministic"`
and `confidence: "high"` — it is deterministic from a persisted id, not an
AI guess, and that provenance is itself queryable rather than asserted in
prose.

**Not backfilled, by rule ("never invent missing relationships"):**
`architecture_component → technical_mechanism` and
`invention_candidate → technical_mechanism` — no FK or id array links
these anywhere in the schema. `backfillProjectImpactGraph`'s return value
names both gaps explicitly (`skippedMissingRelationships`), and
`computeImpactedEntities` surfaces the same gap in its `gaps` array
whenever it would have needed that hop — neither silently returns an
empty (and misleadingly "complete") result.

**Deliberately not mirrored into `entity_links`** (already a proper FK or
join table — see the current-state audit's "risk of a parallel graph"
section): `contribution_invention_links`, `evidence_items.inventionId`/
`candidateId`, `technical_mechanisms.inventionId`,
`commercialization_readiness.inventionId`,
`publication_candidates.contributionId`, `inventions.createdFromCandidateId`.

## 5. Impact propagation logic

`computeImpactedEntities(projectId, changedFilePaths)` (`lib/impactGraph.ts`)
walks, for a set of changed file paths:

file → symbol (`code_symbols.filePath`) → architecture component
(`evidenceSymbolIds` match) → **[gap: no mechanism link — reported, not
faked]** → independently, evidence items whose `sourceId` matches the
project's source (any content change to that source impacts everything
captured from it) → invention/candidate via evidence's direct FK → invention
via `MATCHES` edges → contribution via `contribution_invention_links` →
publication candidate via its `contributionId` FK → readiness rows via
`commercialization_readiness.inventionId`.

Exposed via `GET /projects/:id/impacted-entities`, which reads the
project's most recent `source_change_detected` audit event (already
recorded by last session's change-detection work) for its changed-file
list and returns both the change set and what it impacts.

## 6. Invalidation rules

**Not built this session.** The schema now has the columns to support a
real invalidation ledger (`invalidatedAt`, `analysisVersion`), and
`computeImpactedEntities` can already tell you *what* is impacted, but
this session did not build the deterministic rule engine that would
*write* per-entity invalidation records with cause/prior-state/new-state
for every downstream stage (readiness, publication, doctoral sections).
That is squarely the recommended next task (see Section 16).

## 7. Incremental downstream processing (Section 6 of the prompt)

**Not built this session.** Candidate extraction, invention comparison,
readiness recomputation, and publication regeneration all still run in
full on every audit. `computeImpactedEntities` now provides the exact
input a scoped version of each would need (the impacted id lists) — this
was the prerequisite work, not the scoping itself.

## 8. Status overlay model (Section 7)

**Not built this session.** No new `changeAnalysisStatus` enum or column
was added; the existing source lifecycle status is unchanged.

## 9. Founder actions (Section 9)

**Not built this session** beyond the read-only `GET
/projects/:id/impacted-entities` above. None of "Analyze Changes Now"
(already exists as "changes_only" reaudit), "Compare Before/After", "Mark
Change Reviewed", "Ignore Change", "Mark Source Canonical", "Revert
Derived Analysis", or "Full Rebuild" (already exists as "full_rebuild"
reaudit) were added as new endpoints this session.

## 10. Dashboard changes (Section 10)

**Not built this session.** Per the prompt's own instruction ("do not
build decorative UI before the underlying graph and invalidation logic
are real"), no dashboard panel was added — the graph and propagation
query it would visualize did not exist until this session.

## 11. Authorization (Section 12)

**Not applicable this session.** No new founder-only actions were built,
so there is nothing new to gate. Existing roles
(`FOUNDER`/`ADMIN`/`RESEARCH_REVIEWER`/`PATENT_REVIEWER`/
`ACADEMIC_REVIEWER`/`CONTRIBUTOR`/`VIEWER`) are unchanged; the new
`GET /projects/:id/impacted-entities` route requires only `requireAuth`,
same as the existing project-read routes.

## 12. Test results

New: `artifacts/api-server/tests/impactGraph.test.ts`, 5 tests, all
passing — direct-seed unit tests (no AI dependency, no zip fixtures):
CONTAINS/PART_OF edge creation and exact idempotency (second backfill run
creates 0 new edges), MATCHES edge creation from a candidate's
similar-invention-ids array, the documented architecture→mechanism gap
(both in the backfill summary and in `computeImpactedEntities`'s `gaps`
array), a full modified-file → evidence → invention → contribution chain,
and an empty-changed-file-set no-op.

Regression: re-ran `sourceChangeEvents.test.ts`, `analyzeChangesOnly.test.ts`,
and `codeIntelIncremental.test.ts` (7 tests) — all still pass; the new
`backfillProjectImpactGraph` call added to both `runProjectAudit` and
`runReEvaluate` did not change any existing assertion. `tsc --noEmit`
clean on `api-server`.

## 13. Playwright results

**Not run this session.** No new interactive UI was built (the only new
surface is a read-only API route), so there is no new user flow to cover
with a browser test yet.

## 14. Performance measurements

`backfillProjectImpactGraph` returns real counts (`edgesCreated`,
`edgesAlreadyPresent`, per-relation breakdown) — no savings are claimed
without this measured data. No separate full-run-vs-incremental-run
duration benchmark was added this session (that remains from the prior
session's deferred scope too).

## 15. Known limitations

- `architecture_component → technical_mechanism` cannot be computed —
  this is a real gap in what the system captures today, not a bug in the
  graph. Fixing it requires either extraction changes (have mechanism
  extraction record which architecture components it drew from) or a
  founder-facing manual linking action; neither was in scope this session.
- The impact chain from evidence onward is scoped by `source.id`, not by
  which specific file within a multi-file source changed — a source-level
  archive with one changed file will report every evidence item captured
  from that source as impacted, not just the ones near the changed file.
  This is honest (evidence locators do carry file info) but coarser than
  the file-level precision achieved for the symbol/architecture hop.
- No invalidation records are written yet — `computeImpactedEntities` is
  read-only; nothing is marked stale as a side effect of calling it.

## 16. Production readiness

The graph extension and backfill are safe to run in production as-is:
purely additive schema columns, idempotent backfill, and a read-only query
endpoint behind existing auth. They are not sufficient on their own to
change founder-facing behavior — no UI reads the new endpoint yet.

## 17. Exact next recommended task

Build the invalidation-rule engine (prompt Section 4) using
`computeImpactedEntities`'s output as its input: for each impacted
readiness score / publication candidate / contribution, write an
`entity_links`-adjacent invalidation record (using the new
`invalidatedAt`/`analysisVersion` columns) with cause, prior state, new
state, and an audit event — then scope one real downstream stage (start
with commercialization-readiness recomputation, since
`sweepStaleReadinessScores` already exists as a bulk sweep and just needs
to accept a scoped id list instead of sweeping everything) to only
reprocess what the graph says is impacted.
