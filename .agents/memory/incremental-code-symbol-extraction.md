---
name: Incremental code-symbol/architecture extraction
description: How Analyze-Changes-Only avoids re-running AI symbol/architecture extraction on unchanged files, and where the remaining full-reprocess stages are.
---

`persistCodeIntelligence` always inserts fresh rows per project-version id
(never updates/deletes prior rows), so "carry forward a symbol" for an
unchanged/renamed file means re-inserting it under the new project id with
the same name/description/excerpt — not reusing the old row.

Architecture components can be carried forward too, resolved by symbol
**name** (not id) — every carried-forward symbol keeps its original name, so
`evidenceSymbolNames` lookups resolve correctly without remapping old row
ids to new ones.

**Why:** code symbol + architecture extraction were the only two AI-cost
pipeline stages that scaled with total file/symbol count on every
Analyze-Changes-Only run, even when almost nothing changed — the file
inventory and text-sample stages were already incremental (crc32+size diff
and per-file carry-forward), but symbols/architecture were not.

**How to apply:** when extending incrementality to another stage (candidate
extraction, invention matching, readiness sweep, publication regeneration —
all still full-reprocess as of 2026-07-15), first build a change-set-scoped
"affected entities" notion (an impact/dependency graph) rather than doing it
ad hoc per stage — four independently-invented notions of "affected" will
disagree with each other. See `docs/TRUE_INCREMENTAL_REANALYSIS_REPORT.md`
for the full deferred-scope list and reasoning.
