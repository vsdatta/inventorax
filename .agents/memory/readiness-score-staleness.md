---
name: Readiness score staleness detection
description: How commercialization-readiness staleness is detected without storing a flag, and why invention.updatedAt alone is insufficient.
---

Commercialization-readiness scores are point-in-time snapshots (one row per
compute call). Staleness is **not** a stored boolean — it's computed on read
by comparing the score's `computedAt` against a `lastRelevantChangeAt`
derived live from every signal `computeCommercializationReadiness` reads:
the invention row's `updatedAt`, plus the latest `evidenceItemsTable`,
`validationRecordsTable`, and `inventionComparisonsTable` rows for that
invention.

**Why:** evidence gets inserted by background pipelines (extraction,
project audits), not through the `PATCH /inventions/:id` route, so it never
touches `invention.updatedAt`. A staleness check based only on
`invention.updatedAt` would miss evidence-driven changes — the most common
way scores actually go stale. Computing live also means no code path can
"forget" to mark staleness (unlike a stored dirty-flag that every writer
must remember to set).

**How to apply:** if a new signal is added to
`computeCommercializationReadiness`, add its "latest change" timestamp to
`getLastRelevantChangeAt` in `artifacts/api-server/src/lib/commercialization.ts`
too, or staleness detection will silently miss it.
