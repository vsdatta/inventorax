---
name: Shared dev DB absolute-count test flakiness — root causes and fixes
description: Two specific root causes for flaky absolute-count assertions in shared dev DB tests; both now have concrete, durable fixes.
---

## Root Cause 1 — `impactGraph.test.ts`: global entity sweep in backfill
`backfillProjectImpactGraph` intentionally does a *global*, non-project-scoped sweep of `technicalMechanismsTable`, `researchContributionsTable`, and `publicationCandidatesTable` (these entity types are not project-scoped in the schema). The test's old assertions on aggregate `edgesCreated`/`edgesAlreadyPresent` accumulated counts from the entire shared dev DB history across all sessions — `edgesAlreadyPresent` was observed at 35 instead of expected 2.

**Fix:** Assert on `byRelation.CONTAINS`/`byRelation.PART_OF` (project-scoped relations, not the aggregate totals) with an explanatory comment. Project-scoped relation counts are stable.

## Root Cause 2 — `commercializationBulkRecompute.test.ts`: pagination boundary exclusion
The `/commercialization-readiness/compute-stale` endpoint paginates with `limit=50` (default), `offset=0`, ordered by `inventionsTable.id` (random UUIDs). As the shared dev DB accumulates fixture rows across sessions, this test's specific `staleInv` id (random UUID) increasingly falls outside the first page — its `updatedCount` returned 0 because `staleInv` was never examined.

**Fix:** Replace the single unpaginated HTTP request with a full `sweepAllStale()` helper that loops with `limit=200` until `hasMore=false`, then filter the aggregated results to just this test's own fixtures. This makes the assertion independent of ambient DB growth.

## General Rule
Any test calling a paginated endpoint in a shared dev DB must sweep all pages (loop until `hasMore=false`) or pass an explicit limit large enough to guarantee its own fixtures are included. Never assume `offset=0 + default limit` will cover a specific random-UUID row in a growing table.

**Why:** The shared dev DB is never reset between sessions. Fixtures from earlier test runs accumulate, and random-UUID ordering means any given test's fixture can eventually fall outside the first page of any order-by-id query.
