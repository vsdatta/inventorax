# True Incremental Re-Analysis — Audit of the Existing Pipeline

Date: 2026-07-15
Scope: factual, stage-by-stage audit of how incremental "Analyze Changes
Only" actually is today, gathered by reading `projectAudit.ts`,
`commercialization.ts`, `publicationCandidates.ts`, and the doctoral/academic
plan routes before any code was changed. This is the baseline the build
slice in `TRUE_INCREMENTAL_REANALYSIS_REPORT.md` was scoped against.

## Verdict: half-incremental

| Stage | Incremental today? | Evidence |
|---|---|---|
| File inventory / hashing | **Yes** | Phase 1 compares crc32+size per path against the previous version; unchanged files skip re-fetch and re-hash entirely. |
| Text sample / db-api-signal extraction | **Yes** | Unchanged files reuse their prior text sample and signals verbatim from `retainedIntelligence` (Phase 3, `previousTextByPath`). |
| Code symbol extraction (`extractCodeSymbols`) | **No (until this session)** | Ran one AI call against the *entire* current `textSamples` set on every run, regardless of how many files were unchanged. |
| Architecture mapping (`mapArchitectureComponents`) | **No (until this session)** | Ran one AI call against the *entire* current symbol set every run. |
| Candidate extraction (`extractCandidatesFromCode`) | **No** | Always operates on the full text sample set (first 20 samples), not just files touched by the change set. |
| Invention matching (`findNearestInventionMatches`) | **No** | Always compares against the full `inventionsTable`, not a change-scoped subset. |
| Readiness score sweep (`sweepStaleReadinessScores`) | **Exists, but full-reprocess** | Iterates every invention in the database on each call rather than only those affected by the specific change set. |
| Publication candidate regeneration | **No** | No incremental regeneration tied to specific changed candidates. |
| Doctoral/dissertation readiness | **N/A — manual, not automated** | `academicPlans.ts` / `docxGenerators.ts` are founder-driven planning tools with no automated metric recomputation to make incremental in the first place. |
| Impact/dependency graph across files → symbols → architecture → candidates → evidence → scores | **Does not exist** | No such graph, table, or computation anywhere in the codebase (confirmed by grep). |
| Incremental-status overlay (UP_TO_DATE / CHANGES_DETECTED / …) | **Does not exist** | No status enum, no UI overlay. |
| Founder actions: Analyze Changes Now, View Impacted Entities, Compare Before/After, Ignore Change, Mark Reviewed, Mark Canonical, Revert Derived Analysis, Full Rebuild | **Do not exist** | `View Change Set` (built in a prior session) is the only one of these that exists today. |
| "Change Intelligence" dashboard panel | **Does not exist** | No such panel in the dashboard route/components. |

## Implication for scope

The single largest, most measurable inefficiency was code symbol +
architecture extraction: these two AI calls scale with total file/symbol
count on *every* Analyze-Changes-Only run, even when 99% of files are
untouched — the opposite of what "changes only" promises. This is the slice
built this session (see the report). The remaining items — a full
dependency/impact graph, nine new founder actions, a status overlay enum, a
dashboard panel, incremental candidate/readiness/publication regeneration,
and Playwright E2E/perf benchmarking — are explicitly deferred, with
reasons given in the report, rather than attempted in the same pass.
