# Release 1.0 — Current-State Forensic Audit

**Date:** 2026-07-14
**Scope:** Verifies the actual repository/database/routes/tests against the Release 1.0 continuation prompt's 21 requirement sections. Based on direct code inspection (not prior completion claims). Legend: **COMPLETE** / **PARTIAL** / **BROKEN** / **NOT STARTED** / **BLOCKED** / **DEFERRED**.

## 0. Branding

- Product name unification (VND Inventor Intelligence OS / InventraX → InventoraX OS) — **COMPLETE** (this session). Fixed: `artifact.toml` title, OpenAPI `info.description`, code comments in `googleDrive.ts`/`knowledgeGraph.ts`, memory file. Regenerated codegen so generated client headers pick up the new description. Frontend (`index.html`, `app-shell.tsx`, `App.tsx`) already said "InventoraX OS" from a prior session. `docs/CONSTITUTION.md` and its one reference in `replit.md` intentionally keep the original "InventraX" title — that file is the user-supplied governing constitution document itself (historical/foundational, not live app UI), not a place the rename applies.

## 1. Production Security & Redeployment (Section 2)

| Control | Status | Evidence |
|---|---|---|
| `GET /storage/objects/*` requires auth + ownership | COMPLETE | `requireAuth` + object ACL check in `artifacts/api-server/src/routes/storage.ts` |
| CORS restricted | COMPLETE | `app.ts` restricts to `REPLIT_DOMAINS`, not `*` |
| Helmet headers | COMPLETE | `app.ts` |
| CSP | PARTIAL | `default-src 'none'`, `frame-ancestors 'none'` set; no explicit `script-src`/`style-src`/`connect-src` directives, so the policy is maximally strict but undocumented for a JS app that needs to run at all — verify the SPA actually loads under this CSP in production, not just dev |
| Rate limiting | COMPLETE | 300 req/min global limiter |
| `Cache-Control: no-store` | COMPLETE | global response header |
| `X-Robots-Tag: noindex` | COMPLETE | global response header |
| `robots.txt` | COMPLETE | `artifacts/inventor-os/public/robots.txt` disallows all |
| Global error handler, no stack leakage | COMPLETE | `app.ts` error middleware |
| Expiring/presigned object URLs | COMPLETE | `objectStorageService.getObjectEntityUploadURL()` |
| Export / source-download / audit-report authorization | COMPLETE | `requireAuth` on all export/report routes |

**Verified against the live production URL (`https://inventorax.com`) this session — the production build is STALE and does not yet include these fixes:**

- `robots.txt` in production returns `Allow: /` (crawlable) even though the current source file says `Disallow: /`.
- CORS in production **reflects an arbitrary `Origin` header with `Access-Control-Allow-Credentials: true`** — e.g. `Origin: https://evil.example.com` gets echoed back as an allowed, credentialed origin. The current source (`app.ts`) has an origin allowlist that would reject this; production is running a build that predates that fix.
- `/api/healthz` in production has **no CSP, no `X-Frame-Options`, no `X-Content-Type-Options`, no HSTS-from-Helmet header** in its response — only a platform-level `strict-transport-security` header (set by the Google Frontend proxy, not the app) is present. The app's Helmet middleware does not appear to be taking effect on this route in the deployed build.
- `Cache-Control: no-store` and `X-Robots-Tag: noindex` ARE present and correct on production API responses — those specific fixes are already live.
- The static frontend shell (`GET /`) is served by the platform's static handler (not by the Express app), so none of the Express-level security headers (Helmet, cache-control, X-Robots-Tag) apply to it at all — it is served with a generic `cache-control: private` from Google Frontend infrastructure. This is a structural gap distinct from a code bug: **any header the app needs on the HTML shell itself must be configured at the static-hosting layer, not in `app.ts`.**

**Root cause:** production is running an older successful build than the current source tree — the CORS allowlist and some Helmet config were added/changed after the last publish. **This means the app cannot be marked "production-security-verified" until the user republishes and the checks above are re-run against the new build.** I cannot trigger a production redeploy myself — only the user can click Publish. This is the concrete, first actionable item in Milestone A.

## 2. Unified Analyze Dashboard (Section 3)

PARTIAL. Individual actions exist (Source Vault upload, cloud-link paste/preview/import, project audit ZIP upload, re-evaluate) but they live on separate pages (Source Vault, Project Audits) rather than one unified "Analyze & Build Intelligence" flow with the 9-step wizard and mode auto-recommendation described in the prompt. Task #12 (regression tests for "the guided analyze wizard") implies a wizard already exists in some form — confirm scope overlap before building a second one. No automatic mode recommendation logic (Quick Inventory / Deep Research Audit / Corpus Reconciliation / etc.) exists; today the user must pick the action manually, which task #10 partially targets (completion notification for "Analyze Everything", implying "Analyze Everything" already exists as one action, not nine separate modes).

## 3. Large-Project Ingestion (Section 4)

PARTIAL. Uploads go through presigned direct-to-storage URLs (good — avoids loading a whole archive into the API server's memory), but the project-audit ZIP pipeline (`projectAudit.ts`) still extracts and walks the archive as one job on the server, with a hard-coded file-count/size cap rather than resumable batch checkpoints, worker leases, pause/resume, or partial completion. A 20,000+ file project is very likely to time out or hit the cap today rather than degrade gracefully. No dedicated exclude-list for `node_modules`/`vendor`/build output was found — confirm before assuming large repos are handled efficiently.

## 4. Ephemeral vs Retained Storage (Section 5)

COMPLETE for the core mechanic — `sourceRetention.ts` implements retention-mode deletion logic and the `sources` table carries a retention mode field (also reflected in `commercializationPaths`/evidence design elsewhere in the schema). Not verified this session: deletion receipts, and whether the analysis record explicitly survives raw-file deletion end-to-end with a UI-visible indicator.

## 5. Source Lifecycle (Section 6)

PARTIAL. A status concept exists, but not the full 18-state machine from the prompt (`NOT_ANALYZED` through `RAW_SOURCE_DELETED`) — current statuses are closer to `PENDING/COMPLETED/FAILED` plus ad hoc audit-log states. Re-Audit and Re-Evaluate exist as distinct actions; "Analyze Changes Only" and "Full Rebuild" as separately-named actions were not found. Task #11 (recover stuck audits) and task #17 (surface projects needing re-scan) both sit inside this section — no new task needed here beyond those two plus a possible "expand the status enum" task.

## 6. Cloud Link Ingestion (Section 7)

- Google Drive file/folder link ingestion: COMPLETE, `drive.file` scope only (by design — see memory `google-drive-file-scope.md`). Folder-listing error-path parity between preview and execute was already fixed (see memory `drive-folder-error-handling-parity.md`).
- GitHub repository URL: PARTIAL/COMPLETE for public repos only — no GitHub connector is configured, so only unauthenticated public GitHub endpoints are used (memory: `github-public-repo-ingestion.md`). Private repos are explicitly task #13, still PROPOSED.
- Generic Git repository URL: NOT STARTED beyond GitHub specifically.
- Replit project export link: NOT STARTED — no Replit-export-specific ingestion path exists.

## 7. Code Intelligence (Section 8)

COMPLETE for the grounded subset actually built in Phase 4: `codeSymbolsTable` + `architectureComponentsTable`, wired into both `runProjectAudit` and `runReEvaluate`, AI-based with heuristic-fallback-to-empty (never fabricates) when no AI key is present. NOT STARTED: the exhaustive symbol taxonomy in the prompt (queues, events, workflows, state machines, policy engines, AI agents, tool calls, deployments as first-class symbol types) — current extraction is generic (functions/classes/routes/etc.), not exhaustively typed against every category listed. This is a large, open-ended expansion, not a bug.

## 8. Architecture Intelligence (Section 9)

PARTIAL. Architecture components are extracted and evidence-linked (Phase 4), but there is no interactive visualization, no JSON/CSV/Markdown/SVG export specific to the architecture map (the general export center covers other report types, not this one), and the exhaustive relationship-type taxonomy (event flow, state machine, AI orchestration, etc.) is not modeled as distinct edge types.

## 9. Technical Mechanism Extraction (Section 10)

COMPLETE for the existing `technicalMechanismsTable` pipeline predating Phase 4 — AI-grounded, cites source files. The exhaustive classification list in the prompt (documented concept → deployed, 9 states) was not verified as an exact enum match; today's classification is coarser.

## 10. Invention Discovery (Section 11)

COMPLETE — candidate generation, evidence citation, the founder-gated review endpoint (memory: `founder-gated-invention-promotion.md`), and a duplicate/variation/improvement label set exist. The exact label set in the prompt (`POTENTIAL_INVENTION_CANDIDATE`, `REQUIRES_PATENT_COUNSEL`, etc.) should be diffed against `inventionCandidates`'s actual enum before assuming 1:1 parity — not done this session.

## 11. 346+ Corpus Reconciliation (Section 12) & Priority Registry Imports (Section 13)

NOT STARTED as a dedicated feature. The existing `reconciliation.ts` route tracks internal duplicate/verification status against the declared 340+ total, but has no concept of named external portfolios (Orgenyx, LIFYNX, AAIU, Aegis, Praesora, RESE, RYVYNX, RYVYNX-SC, OrivanX, Astovix, Dyntris, Runex) as separate baselines, and there is no bulk registry import (CSV/spreadsheet) mechanism at all — only per-invention creation via the founder review flow.

**Source material check (via the connected Google Drive, `drive.file` scope):** only two portfolio-related files are currently shared with the app and already imported as sources — `Dyntris Replit.zip` and `Orgenyx Replit.zip` (both already ingested; **not yet reconciled** against the named-portfolio framework, since that framework doesn't exist yet). No files for AegisLayer, LIFYNX, AAIU, Praesora, RESE, RYVYNX, RYVYNX-SC, OrivanX, Astovix, Runex, or "VND TECH platform inventions" are visible to the app yet. See `docs/CORPUS_SOURCE_ACQUISITION_CHECKLIST.md` for exactly what's needed per portfolio.

## 12. Duplicate & Family Intelligence (Section 14)

COMPLETE. `inventionComparisonsTable` classifications (EXACT_DUPLICATE/NEAR_DUPLICATE/VARIATION/IMPROVEMENT/SUBCOMPONENT/PARENT_CHILD/DISTINCT/INSUFFICIENT_EVIDENCE — confirm exact enum matches this list), Invention Family Explorer (Phase 4, built on existing `familyId` + comparisons, no new schema), and a merge endpoint (task #15, just merged) exist. Task #18 (split a family back apart) is the complementary missing piece and is already queued.

## 13. Runtime Evidence (Section 15)

NOT STARTED as a first-class concept. Evidence items today are source-excerpt based; there's no dedicated "runtime evidence" type (test result / API response / screenshot / deployment health check / production evidence) distinct from static source evidence.

## 14. Report Generation (Section 16)

PARTIAL. DOCX export (8 report types) and CSV/JSON/MD exist. Missing report types specific to Phase 4: architecture report, mechanism report, corpus reconciliation report, invention family report, commercialization readiness report, source lifecycle report, audit comparison report. PDF and ZIP evidence bundles were not found.

## 15. Commercialization Readiness (Section 17)

COMPLETE for the deterministic scoring engine built in Phase 4 (see memory `deterministic-scoring-over-ai.md`) plus the first-ever CRUD for `commercializationPathsTable`. NOT built: the specific 9-status enum from the prompt (`CONCEPT` → `COMMERCIAL_READY`) — the current model is a numeric score + factor breakdown, not a named status ladder. A task-agent is currently merging task #16 (keep scores from going stale) and two more follow-ups (#19, #20) were just proposed from that work — do not duplicate.

## 16. Founder Review Command Center (Section 18)

PARTIAL. The Phase 4 aggregation endpoint pulls candidates, conflicts, research gaps, and comparisons into one queue with links out to resolution pages. NOT included yet: corpus discrepancies (doesn't exist), publication/dissertation approvals, locked-record change requests, or safe bulk-review actions (today it's one endpoint, no bulk-approve UI).

## 17. Automated Testing (Section 19)

PARTIAL. Unit/integration test coverage exists per-feature (auth, ingestion, Phase 4 intelligence — 59 tests passing as of this session) but there is **no Playwright/E2E setup at all** — the specific 19-step E2E flow in the prompt (paste link → preview → upload large project → Analyze Everything → inspect intelligence → approve candidate → reconcile → re-evaluate → compare versions → export → audit log → role checks) does not exist in any form.

## Summary Table

| Section | Status |
|---|---|
| 0. Branding | COMPLETE |
| 1. Production security (code) | COMPLETE (code) / **NOT VERIFIED IN PROD** |
| 2. Unified Analyze Dashboard | PARTIAL |
| 3. Large-project ingestion | PARTIAL |
| 4. Ephemeral/retained storage | COMPLETE |
| 5. Source lifecycle state machine | PARTIAL |
| 6. Cloud link ingestion | PARTIAL (Drive complete, GitHub public-only, Git/Replit-export not started) |
| 7. Code intelligence | COMPLETE (core) / open-ended taxonomy NOT STARTED |
| 8. Architecture intelligence | PARTIAL |
| 9. Mechanism extraction | COMPLETE |
| 10. Invention discovery | COMPLETE |
| 11. Corpus reconciliation framework | NOT STARTED |
| 12. Registry imports (item-level) | BLOCKED (awaiting source documents, 2 of 13 portfolios already have raw files) |
| 13. Duplicate/family intelligence | COMPLETE |
| 14. Runtime evidence | NOT STARTED |
| 15. Report generation | PARTIAL |
| 16. Commercialization readiness | COMPLETE (engine) — in-flight staleness follow-ups |
| 17. Founder review command center | PARTIAL |
| 18. Automated testing | PARTIAL (unit/integration good, zero E2E) |

Full dependency-ordered backlog: `docs/RELEASE_1_DEDUPED_BACKLOG.md`. Dependency graph: `docs/RELEASE_1_DEPENDENCY_MAP.md`. Corpus sourcing: `docs/CORPUS_SOURCE_ACQUISITION_CHECKLIST.md`.
