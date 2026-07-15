---
name: entity_links generic graph table
description: A typed, generic, evidence-linked graph edge table already exists (entity_links); any future "build a knowledge/impact/dependency graph" request should extend it, not create a parallel one.
---

`entity_links` (lib/db/src/schema/knowledgeGraph.ts) is a generic graph
edge table already covering most of what a "build a dependency graph"
directive asks for: immutable edge id, typed source/target entity +
id, a large relationship-type enum (`GRAPH_RELATIONSHIP_TYPES`), evidence
IDs, citation IDs, confidence, review status, active/inactive state,
created/updated timestamps. It already has CRUD routes
(`routes/knowledgeGraph.ts`) and at least one real consumer
(`routes/portfolioReconciliation.ts`).

**Why this matters:** several relationships that look like they need a new
graph edge are actually already normalized foreign keys or join tables
elsewhere (e.g. `contribution_invention_links`, `evidence_items.inventionId`/
`candidateId`, `technical_mechanisms.inventionId`,
`commercialization_readiness.inventionId`). Mirroring those into
`entity_links` too would create two sources of truth that can drift.

**How to apply:** before adding any new relationship/graph concept, check
(1) whether `entity_links` already models it structurally — usually only
missing columns, not a missing table; (2) whether the relationship is
already a proper FK/join table elsewhere, in which case read it directly
and do NOT also create an `entity_links` mirror; (3) only backfill
`entity_links` edges for relationships that exist only as a denormalized
JSON/text[] id array today (that was the actual gap found in this
codebase — see `docs/IMPACT_GRAPH_CURRENT_STATE_AUDIT.md`). One confirmed
real gap with no persisted link at all: `architecture_components` →
`technical_mechanisms` — don't invent data to fill it; report it as a
named gap instead.
