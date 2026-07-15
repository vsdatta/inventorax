# Invalidation Engine & Scoped Downstream Processing — Report

## What this builds on (not rebuilt)

Per instruction, none of the following were rebuilt — they were extended:
- `entity_links` graph, `backfillProjectImpactGraph`, `computeImpactedEntities` (`impactGraph.ts`)
- Source change detection (`recordSourceChangeEvent`, the `source_change_detected` audit event)
- Incremental code-symbol/architecture extraction

## What was built

### 1. Invalidation records (`invalidation_records` table, `invalidationEngine.ts`)

A durable, append-mostly ledger: one row per (entity, triggering revision). Causal
fields (`cause`, `entityType`/`entityId`, `previousState`/`newState`, `explanationChain`)
are set once at insert and never modified. The only permitted mutations after
insert are resolving fields: `recomputedAt`/`recomputedBy`/`auditEventId`, or
`failedAt`/`errorMessage` on failure. This satisfies "immutable invalidation
records" while still letting a ticket move from waiting → resolved.

**Idempotency**: `recordInvalidation` checks for an existing *open* ticket
(same entityType + entityId + sourceRevision, `recomputedAt`/`failedAt` both
null) before inserting. Repeat-invalidation of the same change is a no-op;
confirmed by test (`invalidationEngine.test.ts`, "does not open a second
ticket ... idempotent repeat invalidation").

**Scope**: only three entity types are tracked —
`commercialization_readiness`, `research_contribution`,
`publication_candidate` — because those are the only downstream stages with
a real recompute step in this codebase today. See "Deliberately not
scoped" below for why dissertation/book chapters and candidate matching are
excluded, and "Known limitations" for the missing generic
`research_contribution` recompute.

### 2. `invalidateFromChangeSet(projectId)`

Reads the project's latest `source_change_detected` audit event, feeds the
changed file paths into the existing `computeImpactedEntities`, and opens
invalidation tickets for every entity the impact graph says was touched.
Wired into `runProjectAudit` and `runReEvaluate` right after
`backfillProjectImpactGraph`, so every audit that produces a change set also
produces an explainable ticket trail — additive, not a replacement for
anything.

### 3. Scoped recompute — additive to the existing full sweep, not a replacement

`recomputeInvalidatedReadinessScores` and
`recomputeInvalidatedPublicationCandidates` resolve **only** entities with an
open ticket. Everything else is left untouched ("reused"). This is measured,
not estimated — every scoped-recompute test asserts the untouched entity's
row count is unchanged while the invalidated entity's is not (see
`invalidationEngine.test.ts`, "recomputes only entities with an open ticket").

**Deliberate decision: the automatic post-audit cascade's full sweep
(`sweepStaleReadinessScores` in `runPostAuditCascade`) was left in place,
unmodified, running before the new scoped step.** Reason: an existing
regression test (`postAuditReadinessCascade.test.ts`) requires the cascade to
catch staleness from causes the impact graph does not model — a direct PATCH
to an invention, a new validation record, a new invention comparison — none
of which are file changes the graph can see. Replacing the sweep with a
graph-scoped-only recompute would silently regress that documented
behavior. The new engine instead runs as an additional step in the same
cascade: the sweep is the safety net, the engine is the explainable,
efficient fast path for the (common) case of an actual source change.

### 4. Change explainer (`explainInvalidation`)

Given an entity type + id, returns the latest ticket's status
(`waiting`/`recomputed`/`failed`/`never_invalidated`), cause, and ordered
`explanationChain` — a plain-English hop list built from real
`computeImpactedEntities` output at write time, e.g. "Source X changed →
changed file Y → evidence linked to invention Z → invention Z's readiness
depends on that evidence." Exposed at
`GET /api/invalidations/:entityType/:entityId/explain`.

### 5. Change Intelligence data endpoint + panel

`GET /api/projects/:id/change-intelligence` returns real counts
(waiting/recomputed/failed, overall and per entity type) plus the current
impact-graph result for the latest change. A new
`ProjectChangeIntelligencePanel` on the project detail page
(`artifacts/inventor-os`) renders these counts and a "Process now" button
that calls the new founder-triggered endpoint.

### 6. Founder-triggered scoped processing endpoint

`POST /api/projects/:id/process-invalidations` (role-gated: ADMIN/FOUNDER)
opens tickets from the latest change (idempotent if already open) and
resolves exactly those tickets, returning measured `recomputedCount`,
`failedCount`, and wall-clock `durationMs` — never estimated figures.

## Deliberately not scoped, with reasons

- **Scoped doctoral/dissertation recalculation (prompt section 4)**: there is
  no generation or recalculation logic to scope. Dissertation/book chapters
  are explicitly planning-only in `academicPlans.ts` (an existing code
  comment states "PLANNING ONLY... chapters [manual]"), populated by manual
  founder input, not computed from evidence. Nothing to invalidate.
- **Incremental candidate matching (prompt section 5)**: `invention_candidates.similarInventionIds`
  is read by `impactGraph.ts` but is **never written by any code path** in
  this codebase (confirmed by exhaustive grep) — it is an unused/aspirational
  column. Real duplicate detection happens through
  `inventionComparisonsTable`, populated only by the manual, per-pair
  `/invention-comparisons/compare` endpoint — already on-demand, not a bulk
  sweep that needs incremental scoping.
- **"Founder review required" status bucket (prompt section 8)**: no existing
  schema state on readiness or publication-candidate rows maps to "needs
  founder review" as distinct from waiting/recomputed/failed. Adding one
  would be a product decision (what triggers it, who clears it) this session
  did not make unilaterally. The three real statuses the ledger tracks today
  are exposed honestly instead of inventing a fourth with no backing logic.

## Already satisfied, verified rather than assumed

- **Graph versioning (prompt section 6)**: `entity_links` rows are
  insert-only from the backfill (`createEdgeIfMissing`); the one existing
  `.update(entityLinksTable)` call (`routes/knowledgeGraph.ts`, the entity-link
  PATCH route) is restricted by its request schema (`UpdateEntityLinkBody`) to
  review metadata only — `description`, `evidenceStrength`, `confidence`,
  `supportingEvidenceIds`, `citationIds`, `notes`, `reviewStatus`, `active`.
  It cannot touch `sourceId`/`targetId`/`relation`, so no code path overwrites
  an edge's causal identity in place. `version` is incremented on that
  metadata-only update, which is enough to detect "this edge was reviewed
  since it was created" without a full history table. No change was needed.

## Tests

`artifacts/api-server/tests/invalidationEngine.test.ts` (9 tests): idempotent
repeat invalidation, new ticket on a new revision after resolution with
history preserved on the old one, scoped recompute touching only the
invalidated entity, retry-after-failure, scoped publication regeneration,
`never_invalidated` for untouched entities, and authorization (401 unauth,
403 non-privileged role, 200 for founder) on the new route.

Regression suite re-run and passing after the `runPostAuditCascade` change:
`postAuditReadinessCascade.test.ts`, `commercializationBulkRecompute.test.ts`,
`impactGraph.test.ts`, `publicationCandidateAutoGeneration.test.ts` — 21
tests total, all passing, confirming the existing full-sweep behavior is
unchanged.

## Measured performance signal

From `invalidationEngine.test.ts`'s scoped-recompute case: with one stale and
one untouched invention seeded, a scoped call
(`recomputeInvalidatedReadinessScores`) recomputes exactly 1 (`recomputedCount: 1`)
and reuses the other (its readiness-score row count stays at 1, not 2). The
`process-invalidations` route returns this same shape
(`readiness.recomputedCount`, `publications.recomputedCount`,
measured `durationMs`) live for any project, so a founder can see the actual
reused-vs-recomputed ratio for their own registry rather than a
project-wide estimate.

## Known limitations for future work

- `recomputeInvalidatedPublicationCandidates` resolves tickets by calling the
  existing create-if-missing generator against the (already-existing) row's
  contribution; there is no true re-draft-in-place primitive for publication
  candidates today, so a resolved ticket confirms the candidate was
  reconciled with its current contribution, not that its prose was
  regenerated from scratch. A genuine re-draft-in-place capability is a
  product decision (should AI silently overwrite a founder-edited draft?)
  left to a future task.
- `research_contribution` tickets are opened by `invalidateFromChangeSet` but
  have no dedicated recompute function yet (no code path recomputes a
  contribution's own fields today) — they surface on the Change Intelligence
  panel as "waiting" so founders can see the gap, but `process-invalidations`
  does not resolve them. This is an honest reflection of what has a real
  recompute step vs. what does not, not a bug.
