# Release 1.0 — Deduplicated Execution Backlog

Deduped against existing project tasks as of 2026-07-14: #9 (mobile sidebar), #10 (Analyze Everything completion notice), #11 (stuck-audit recovery), #12 (guided-wizard regression tests), #13 (private GitHub repos), #14 (duplicate-import prevention), #15 (family reassignment — MERGED), #16 (readiness staleness — MERGING), #17 (re-scan visibility — PENDING), #18 (family split — PENDING), #19/#20 (readiness staleness follow-ups — PROPOSED, spawned by #16's work). None of the items below duplicate those; where a prompt requirement is already fully covered by one of them, it's listed under "Already tracked" instead of re-proposed.

## Milestone A — Production Security & Redeployment Verification
**Priority: 1 (recommended first build slice — see bottom of this doc)**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| A1. Redeploy latest build + external verification | Trigger a production redeploy of the current build, then run the ~20-point external check (unauthenticated storage/API access, cross-user isolation, CORS, CSP/Helmet headers, no-store, noindex, robots.txt, no stack traces, no source maps, no debug endpoints, expired signed-URL rejection) against the live URL. Write findings to a Security Verification Report. | None — all code-side controls already exist (see audit) | Low (redeploy is reversible; verification is read-only) | 0.5–1 session | deployment config only, no code changes expected unless a check fails | Yes |

Note: this is a deploy + verify action, which the founder approved. If verification uncovers a real gap (e.g. the CSP is too strict for the SPA to load, or a route is missing `requireAuth`), fixing it becomes its own sub-task before re-verifying — do not mark this milestone done on a partial pass.

## Milestone B — Unified Dashboard & Source Lifecycle
**Priority: 3**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| B1. Expand source status enum to the full lifecycle | Add the missing intermediate statuses (`INVENTORY_RUNNING`, `CODE_ANALYSIS_RUNNING`, `ARCHITECTURE_ANALYSIS_RUNNING`, `SOURCE_CHANGED`, `REAUDIT_RECOMMENDED`, `ARCHIVED`, `RAW_SOURCE_DELETED`) to the sources table + surface them in the UI status badge. | None | Medium (touches a core enum used across ingestion pipeline) | 1 session | `lib/db/src/schema`, `projectAudit.ts`, `extraction.ts`, `source-vault.tsx` | Yes |
| B2. "Analyze Changes Only" as a distinct action | Today only Re-Audit (full) and Re-Evaluate (re-run intelligence without re-ingesting) exist. Add a lighter action that only reprocesses sources whose hash changed since the last run. | B1 (benefits from richer status, not strictly blocking) | Medium | 1 session | `projectAudit.ts`, `sources.ts` route, project-detail UI | Yes |
| — Already tracked | Mobile sidebar (#9), Analyze-Everything completion toast (#10), stuck-audit recovery (#11), guided-wizard regression tests (#12) | — | — | — | — | — |

## Milestone C — Large-Project Ingestion & Ephemeral Processing
**Priority: 4**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| C1. Batch/resumable ZIP audit pipeline | Replace the single-job archive walk with chunked batch processing + a durable checkpoint row so a 20k+-file archive can pause/resume across multiple worker ticks instead of running (and potentially timing out) in one shot. | B1 (uses richer status for progress reporting) | High (core ingestion path, must not regress existing audits) | 2–3 sessions | `projectAudit.ts`, new `auditCheckpoints` table | No — split into (a) checkpoint schema + resumable loop, (b) exclude-list + prioritization, (c) tests |
| C2. Default exclude-list for ingestion | Skip `node_modules`, `vendor`, build output, coverage, lockfiles-as-binaries by default during ZIP inventory, with an advanced override toggle. | None | Low | 0.5 session | `projectAudit.ts` | Yes |
| C3. Deletion receipts for ephemeral sources | When a raw file is deleted under `EPHEMERAL_ANALYSIS` retention, write a permanent, queryable deletion receipt (who/when/what hash) distinct from the general audit log. | None | Low | 0.5 session | `sourceRetention.ts`, new receipt table or reuse `auditEvents` with a dedicated event type | Yes |

## Milestone D — Code, Architecture & Mechanism Intelligence (expansion)
**Priority: 5 (lowest urgency — current Phase 4 core already covers the load-bearing cases)**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| D1. Architecture map exports + visualization | Add JSON/CSV/Markdown export for the architecture map, plus a simple interactive node/edge viewer on the project-detail page. | None | Medium | 1–2 sessions | `codeIntelligence.ts` route, `project-code-intelligence.tsx` | Yes (export) / maybe not (full interactive viz) |
| D2. Expand code-symbol taxonomy | Extend AI extraction prompt + `codeSymbolsTable.symbolType` enum to cover queues/events/state machines/policy engines/AI agents/tool calls as distinct types, not lumped into "function". | None | Low–Medium (prompt-engineering risk: must stay grounded, never fabricate types not present) | 1 session | `projectAudit.ts` extraction prompt, schema enum | Yes |
| — Already tracked | Re-scan visibility for stale projects (#17) | — | — | — | — | — |

## Milestone E — Invention Discovery & Founder Review (expansion)
**Priority: 3**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| E1. Reconcile candidate/comparison label enums against the prompt's exact lists | Diff `inventionCandidates` label enum and `inventionComparisons` classification enum against the prompt's exact lists (`POSSIBLE_SUBCOMPONENT`, `POSSIBLE_PARENT_CHILD_RELATIONSHIP`, `REQUIRES_PRIOR_ART_REVIEW`, etc.); add any missing labels. | None | Low | 0.5 session | schema enums, review UI dropdowns | Yes |
| E2. Bulk review actions in Founder Review Command Center | Add multi-select + bulk approve/reject for candidates in the review queue (today it's one-at-a-time). | None | Medium (must preserve the founder-gated single-mutation-endpoint rule — bulk action should loop calls to the existing endpoint, not add a new mutation path) | 1 session | `founder-review.tsx`, existing review endpoint (unchanged) | Yes |
| — Already tracked | Family split (#18), family reassignment (#15, merged), readiness staleness (#16/#19/#20, in flight) | — | — | — | — | — |

## Milestone F — Corpus Reconciliation Framework
**Priority: 2 (build the framework now; do not wait on source uploads)**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| F1. Named-portfolio schema + baseline tracking | New table(s) to declare each named portfolio (Orgenyx, LIFYNX, AAIU, Aegis, Praesora, RESE, RYVYNX, RYVYNX-SC, OrivanX, Astovix, Dyntris, Runex, VND TECH platform) with its declared/documented count as a baseline, independent of whether item-level records exist yet. | None | Medium (new schema, must not collide with existing `reconciliation.ts`) | 1 session | new `lib/db/src/schema/corpusPortfolios.ts`, new route | Yes |
| F2. Bulk registry import (CSV/spreadsheet) | Generic importer: upload a CSV/spreadsheet of registry rows (original ID, title, mechanism, source doc, status) into a portfolio's item-level records, without registering them as real inventions — they land as a distinct "registry import row" pending founder promotion through the existing candidate-review path. | F1 | Medium–High (must not create a second invention-mutation path — imported rows are candidates, not inventions, per the founder-gated rule) | 1–2 sessions | new import route, reuses `inventionCandidates`-style shape | Yes |
| F3. Portfolio reconciliation dashboard | Per-portfolio view: declared vs. imported vs. unique vs. verified vs. implemented vs. duplicate counts, plus "next action" and confidence, as specified in section 12. | F1, F2 | Medium | 1 session | new page, aggregation route | Yes |

## Milestone G — Registry Imports (item-level population)
**Priority: BLOCKED per-portfolio — see `docs/CORPUS_SOURCE_ACQUISITION_CHECKLIST.md`**

Cannot start until source documents are uploaded for each portfolio. Two portfolios (Dyntris, Orgenyx) already have a raw project ZIP shared via Drive and imported as a source — those can go through the *existing* project-audit pipeline today to extract code intelligence and invention candidates, but that's audit-derived evidence, not the same thing as importing their declared canonical registries (INV-001..063 for Orgenyx, etc.), which still requires the actual registry document/spreadsheet per the checklist.

## Milestone H — Playwright & Release Verification
**Priority: 4**

| Task | Scope | Depends on | Risk | Effort | Files | One session? |
|---|---|---|---|---|---|---|
| H1. Playwright scaffold + auth bypass | Stand up Playwright with the existing test-only seeded identities (`test_founder`, etc.) for authenticated E2E runs. | None | Low | 0.5 session | new `e2e/` package or `artifacts/inventor-os/e2e` | Yes |
| H2. Core E2E happy path | One flow: sign in → paste cloud link → preview → upload → analyze → inspect intelligence → approve a candidate → export. A reduced version of the prompt's 19-step flow, not all 19 steps in one sitting. | H1 | Medium | 1 session | e2e test files | Yes |
| H3. Additional E2E coverage (reconciliation, re-evaluate, version compare, role checks) | Remaining steps from the prompt's 19-step list. | H1, H2, F1–F3 | Medium | 1–2 sessions | e2e test files | Split |

## Milestone I — Release 1.0 Report & Deployment Closure
**Priority: last**

| Task | Scope | Depends on | Risk | Effort |
|---|---|---|---|---|
| I1. `docs/INVENTORAX_RELEASE_1_COMPLETION_REPORT.md` | Final report per the prompt's 31-point outline, written only once Milestones A–H (or an explicitly agreed subset) are actually done — not before. | All prior milestones (or a founder-agreed subset) | Low | 0.5 session |

---

## Recommended execution order

1. **Milestone A** (production redeploy + external security verification) — zero new schema risk, closes the biggest actual gap (everything is "complete in code, unverified in prod"), and is a release gate per the prompt's own acceptance criteria.
2. **Milestone F1** (corpus portfolio baseline schema) — safe to build immediately in parallel with A; unblocks the reconciliation framework without waiting on any upload.
3. **Milestone B1/B2, C2, C3** — lower-risk lifecycle/ingestion improvements.
4. **Milestone C1** — the large, higher-risk ingestion rework; do this once B/C-small items land so status reporting is in place first.
5. **Milestone D, E** — intelligence/review UX expansions.
6. **Milestone F2/F3 and G** — as source documents arrive.
7. **Milestone H** — Playwright, once the above surfaces are stable (writing E2E against a still-shifting UI wastes effort).
8. **Milestone I** — final report, last.

## First recommended build task

**A1 — Production redeploy + external security verification.**

Why first: every individual security control already exists in code (see audit), but none has been confirmed running in the actual deployed environment — this is explicitly called out as a Release 1.0 gate in the prompt, requires no new schema or feature work, carries the lowest implementation risk of anything in this backlog, and either confirms the app is ready on this axis or surfaces a concrete, fixable gap immediately rather than late.

Can be completed in one session: yes, assuming no critical issue is found (if one is found, fixing + redeploying + re-verifying becomes a short follow-on within the same milestone, not a new one).

What remains blocked: Milestone G (item-level registry population) for 11 of 13 named portfolios, pending source document upload — see checklist.

Tasks to close/merge/rename: none should be closed — #9–#20 all remain valid and non-overlapping with this backlog. No existing task should be renamed.
