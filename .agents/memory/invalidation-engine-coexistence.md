---
name: Invalidation engine coexists with full sweep
description: Why a new graph-scoped recompute layer was added alongside (not instead of) an existing full-registry sweep, and two related dead-code/versioning findings from the same audit.
---

## Scoped invalidation engine is additive, not a replacement

`recomputeInvalidatedReadinessScores`/`recomputeInvalidatedPublicationCandidates`
(`invalidationEngine.ts`) resolve only entities with an open invalidation
ticket. They run in `runPostAuditCascade` **after**, not instead of, the
existing full `sweepStaleReadinessScores` call.

**Why:** `postAuditReadinessCascade.test.ts` asserts the cascade must catch
staleness from causes the file-change impact graph cannot see (a direct
invention PATCH, a new validation record, a new invention comparison — none
are file changes). Swapping the full sweep for a graph-scoped-only recompute
would silently regress that documented behavior. Keep both: the sweep is the
safety net, the scoped engine is the fast, explainable path for real source
changes (exposed via ticket counts + change explainer on the frontend).

**How to apply:** when adding a new "smarter"/scoped recompute mechanism on
top of an existing unconditional sweep elsewhere in this codebase, check for
a regression test asserting the sweep's non-graph-tracked coverage before
assuming it's safe to replace. Default to additive.

## `invention_candidates.similarInventionIds` is a dead column

Read by `impactGraph.ts` but never written by any code path (confirmed by
exhaustive grep as of this writing). Real duplicate detection goes through
`inventionComparisonsTable` via the manual `/invention-comparisons/compare`
endpoint. Don't build "incremental candidate matching" against this column
without first re-confirming something now writes it — it was aspirational
schema, not live logic.

## `entity_links` PATCH is metadata-only by schema, not by convention

The entity-link update route's request schema
(`UpdateEntityLinkBody`) only allows review metadata
(description/evidenceStrength/confidence/supportingEvidenceIds/citationIds/notes/reviewStatus/active) —
it structurally cannot touch `sourceId`/`targetId`/`relation`. So the graph's
"edges are append-only, never overwritten in place" property is enforced by
the zod schema, not just by discipline. Verify this schema hasn't loosened
before assuming any future edge-versioning work is unnecessary.
