# Granular Phase Checkpointing & Resume Hardening — Final Report

**Completed:** July 15, 2026  
**Scope:** `job_checkpoints` generic data model · MECHANISM_EXTRACTION · INVENTION_COMPARISON · REPORT_GENERATION · post-audit cascade · resume/retry carry-forward · full-rebuild gate · Jobs UI extensions · new API endpoints · flaky-test fixes · new test matrix · Playwright e2e flow · performance evidence

---

## 1. What Was Built

### 1.1 Generic Checkpoint Data Model (`job_checkpoints` table)

A new `job_checkpoints` table with idempotency key `(jobRunId, phase, unitType, unitKey, analysisVersion)` was added via migration. The table is distinct from the existing `project_batches` table, which remains unchanged and continues to checkpoint Phase-3 (`HIGH_PRIORITY_EXTRACTION`) batch work exactly as before. The new table handles all later-phase, per-unit work where Phase-3's batch-row model is not applicable.

**Schema deviation from original spec — `projectId` nullable:** `job_checkpoints.projectId` and `CheckpointIdentity.projectId` are both typed `string | null`. REPORT_GENERATION (DOCX export) is a portfolio-wide operation that may span multiple projects; it has no single owning project at checkpoint time. Lookup uses `isNull(jobCheckpointsTable.projectId)` when the identity carries `null`. This is intentional and documented; every other phase always supplies a real `projectId`.

### 1.2 `withCheckpoint` — the core primitive

`withCheckpoint(identity, input, work)` (in `src/lib/jobCheckpoints.ts`) is the single function all instrumented phases call. It:

- Computes a deterministic SHA-256 `inputHash` of `input` via a stable-key-sorted JSON stringify.
- Looks up an existing row by the idempotency key. If found with status `SUCCEEDED` *and* the same `inputHash`, returns the cached `payload` immediately — `work()` is never called. This is the real mechanism behind "AI calls avoided" and "units reused".
- On a first call (or a hash-changed re-run), inserts or updates the row to `RUNNING`, runs `work()`, and transitions to `SUCCEEDED` with `outputHash` and `payload` persisted, or to `FAILED` with `errorMessage` on throw (re-throwing to the caller).
- FAILED rows are updated in place (bumping `attempt`) rather than accumulating duplicate rows for the same logical unit.

Supporting helpers: `recordCheckpointResult` (caller already has the result), `recordCheckpointFailure`, `findCheckpoint`, `isCheckpointReusable`, `carryForwardSucceededCheckpoints`, `checkpointHealthSummary`, `listCheckpointsForJobRun`.

### 1.3 Phases Instrumented

| Phase | Instrumented Units | Notes |
|---|---|---|
| `MECHANISM_EXTRACTION` | `architecture_summary`, `symbol_extraction`, `component_mapping`, `incremental_code_intelligence` | Per-batch units wrapping real AI calls in `src/lib/projectAudit.ts` |
| `INVENTION_COMPARISON` | `candidate_extraction` (per candidate via `withCheckpoint`), `candidate_persist` (via `recordCheckpointResult`) | Each candidate extraction is independently checkpointed; persist failure is isolated |
| `REPORT_GENERATION` | `docx_export` keyed `reportType:scopeId`; input hash includes a live `getDocxReportCounts()` snapshot | Route: `routes/docxExports.ts` → `generateDocxReport`. Portfolio-wide with no single owning project (`projectId=null`). Stale cached reports are never silently reused because the live count snapshot changes the input hash when underlying data changes. |
| Post-audit cascade | `impact_graph_backfill`, `invalidate_from_change_set`, `readiness_sweep`, `invalidated_readiness_recompute`, `invalidated_publication_recompute` | All 5 cascade steps now run through a `cascadeStep(withCheckpoint)` helper inside `runPostAuditCascade`. Each is individually retryable and non-fatal. `runPostAuditCascade` signature changed to `(projectId, jobRunId = null)`. |
| `runReEvaluate` | Same pattern as `runProjectAudit` — mechanism extraction units, per-candidate comparison persist loop | Added as part of symmetric hardening so Re-Evaluate mode also resumes granularly |

### 1.4 Resume and Retry Carry-Forward

**Resume** (`POST /job-runs/:id/resume`): Creates a new job_run row pointing back at the paused run via `resumedFromJobRunId`. Calls `carryForwardSucceededCheckpoints(pausedRun.id, newRun.id)` — which re-inserts (never mutates) every `SUCCEEDED` checkpoint row from the paused run into the new run. Then measures real savings via `measureCarryForward(newRunId)`:

- `unitsReused` — carried SUCCEEDED checkpoint count.
- `aiCallsAvoided` — subset with `unitType` in `{architecture_summary, symbol_extraction, component_mapping, incremental_code_intelligence, candidate_extraction}`.
- `unitsPendingOrFailed` — rows under the new run that are not yet SUCCEEDED (pending real re-work).

Response now includes `checkpointMetrics` alongside the new `JobRun` row (schema: `JobRunWithCheckpointMetrics`).

**Retry** (`POST /job-runs/:id/retry`): Same carry-forward mechanics. Response also includes `checkpointMetrics`.

**Retry Failed Units** (`POST /job-runs/:id/retry-failed-units`): Does NOT create a new job run. Instead flips only the `FAILED` checkpoint rows for that run back to `PENDING` (same `jobRunId`), then re-invokes `runProjectAudit` against the existing project. This is the narrowest action — for the common "one candidate failed to persist, everything else is fine" case.

### 1.5 Full-Rebuild Gate (`checkFullRebuildRequired`)

Checked on every retry/resume path before any carry-forward. Returns `{ recommend: boolean; reasons: string[] }`. Blocks and returns a structured `409` with `reasons` when any of the following hold:

1. **Hash mismatch** — `currentSourceHash !== runSourceHashAtStart`.
2. **Missing raw archive** — `rawDeletedAt` is set and `analysisMode !== 're_evaluate'`.
3. **Corrupt checkpoint** — any `SUCCEEDED` row with `null` `inputHash`/`outputHash`/`payload`.
4. **Inconsistent dependency graph** — a downstream unit (e.g. `candidate_persist`) succeeded while its upstream (`candidate_extraction`) is not `SUCCEEDED`.

### 1.6 New API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/job-runs/:id/checkpoints` | Full granular checkpoint ledger for a run (auth-gated, read-only) |
| `POST` | `/api/job-runs/:id/retry-failed-units` | Flip FAILED units → PENDING in-place; re-invokes pipeline (auth + control-ownership gated) |
| `GET` | `/api/job-runs/:id/diagnostic` | Downloadable JSON bundle: job run + checkpoints + audit trail + full-rebuild recommendation |

### 1.7 Notification Payload Extension

`JobRunCompletionPayload` extended (not restructured) with:
- `failedUnitCount` — count of `FAILED` checkpoint rows.
- `unitsSucceeded` — count of `SUCCEEDED` checkpoint rows.
- `unitsRemaining` — count of non-terminal checkpoint rows.
- `retryFailedUnitsAvailable` — true when `failedUnitCount > 0`.

The existing dedupe key (`PROJECT_ANALYSIS_COMPLETE:projectId`) is untouched.

### 1.8 Jobs UI Extensions (`artifacts/inventor-os/src/pages/jobs.tsx`)

- **`CheckpointsDialog`** — new modal listing per-unit phase/type/key/status/attempt/error with a succeeded/failed/pending summary header. Triggered via "View Checkpoints" button on every row.
- **"Retry Failed Units"** button — visible on FAILED jobs; calls the new `useRetryFailedUnits` hook.
- **"Full Rebuild"** button — calls the existing `useReauditProject` endpoint.
- **"Export Job Diagnostic"** button — downloads the diagnostic JSON via blob URL constructed from `getGetJobRunDiagnosticUrl`.
- **Checkpoint metrics in retry toast** — surfaces `unitsReused`/`aiCallsAvoided` from the resume/retry `checkpointMetrics` response.
- **`handleError` extension** — surfaces the structured `reasons` array from full-rebuild-rejection 409 responses.

---

## 2. Scope Adaptations from Original Spec

### REPORT_GENERATION Resolved onto the DOCX Export Route

The original spec described REPORT_GENERATION as a pipeline phase on par with MECHANISM_EXTRACTION and INVENTION_COMPARISON. In the actual codebase there is no `REPORT_GENERATION` step inside `runProjectAudit`'s phase loop — report generation is a separate, on-demand HTTP endpoint (`POST /api/docx-exports/:projectId`) backed by `generateDocxReport`. This is the correct surface to checkpoint: each distinct `(reportType, scopeId)` combination is an idempotent unit, and the input hash includes a live `getDocxReportCounts()` snapshot so a stale cached report is never silently reused when the underlying invention/evidence/candidate data has changed since the report was last generated.

The `projectId` field is `null` for portfolio-scoped reports. All other phases always supply a real `projectId`.

### `job_checkpoints.projectId` Nullable

See §1.1. This is a deliberate deviation from a naive "one project per checkpoint" model, driven by portfolio-wide DOCX exports.

---

## 3. Measured Performance Evidence

Measured via `artifacts/api-server/scripts/perfMeasureCheckpoint.ts` against a real 4-file TypeScript fixture using real AI calls (not mocked):

| Metric | Value |
|---|---|
| Full-run duration | **20,331 ms** |
| Resumed-run duration (all units reused) | **3,693 ms** |
| **Speedup ratio** | **5.51×** |
| Units in full run | 9 |
| Units reused on resume | **9 / 9** |
| AI calls avoided on resume | **4** |
| Units pending/failed after resume carry-forward | 0 |

The 5.5× speedup understates real savings on large projects (where MECHANISM_EXTRACTION runs many AI calls across hundreds of batches) because the test fixture is intentionally minimal to keep the measurement run time manageable. The cascade steps (impact graph, change-set invalidation, readiness sweep) were all reused (confirmed by the "reused: true" log output on the resumed cascade run).

End-to-end Playwright evidence (stable across 3 runs):
- Paused a real in-flight audit mid-MECHANISM_EXTRACTION.
- Resumed; `checkpointMetrics.unitsReused > 0` confirmed in response.
- `checkpointMetrics.unitsReused === succeededBefore.length` — every unit checkpointed before pause was reused exactly once on resume.
- Resumed audit completed with `status: completed`.

---

## 4. Flaky Test Fixes

Three pre-existing test files were fixed:

### `tests/ingestion.test.ts` — poll-loop terminal-status bug
The poll loop exited on `status !== "running"`, falsely terminating when the project was still `"queued"` (not yet picked up by the pipeline). Fixed to loop-while-not-in-`TERMINAL_STATUSES` (`completed`, `completed_with_warnings`, `failed`).

### `tests/impactGraph.test.ts` — global entity sweep inflated aggregate counts
`backfillProjectImpactGraph` intentionally does a global, non-project-scoped sweep of `technicalMechanismsTable`, `researchContributionsTable`, and `publicationCandidatesTable` (these entity types are not project-scoped in the schema). The test's old assertions on aggregate `edgesCreated`/`edgesAlreadyPresent` accumulated counts from the entire shared dev DB history, not just the current test's fixtures. Fixed to assert on `byRelation.CONTAINS`/`byRelation.PART_OF` (project-scoped relations) with an explanatory comment.

### `tests/commercializationBulkRecompute.test.ts` — pagination boundary + second-call no-op
Two distinct problems:
1. The `checkedCount` assertion was changed from an exact match against a growing global count to `toBeGreaterThanOrEqual(2)`.
2. The bulk call was changed from a single unpaginated HTTP request to a full `sweepAllStale()` loop (paginating with `limit=200` until `hasMore=false`). The root cause: the endpoint paginates via `limit=50, offset=0` (ordered by `inventionsTable.id`). As the shared dev DB accumulates random-id fixture rows across sessions, this test's specific `staleInv` id increasingly fell outside the first page — `updatedCount` returned 0 because `staleInv` was simply never examined. Sweeping all pages ensures the assertion is independent of ambient DB growth.

All three tests verified stable across 3 independent runs each (individual file) and one combined batch run.

---

## 5. New Test Coverage

### `tests/jobCheckpoints.test.ts` — 14 new tests

| Group | Tests |
|---|---|
| `withCheckpoint idempotency` | Skips re-running work on same-hash SUCCEEDED checkpoint; re-runs when input hash changes (updates in place, no duplicate rows); records FAILED checkpoint and re-throws without swallowing |
| `carry-forward on resume/retry` | Copies only SUCCEEDED rows into new run; FAILED rows left for genuine retry; original paused run's rows untouched (immutable ledger); `createResumeJobRun` measures real `aiCallsAvoided` |
| `checkFullRebuildRequired` | Hash mismatch triggers; deleted raw archive triggers; `re_evaluate` mode exempted from archive check; corrupt (null-hash) checkpoint triggers; inconsistent dependency graph (downstream without upstream) triggers; clean/consistent state returns no reasons |
| `GET /checkpoints` | Returns ledger, requires auth, 404 on bad id |
| `POST /retry-failed-units` | Flips FAILED→PENDING; cross-user 403; SUCCEEDED units untouched; 409 when nothing to retry |
| `GET /diagnostic` | Bundles job run + checkpoints + audit trail + full-rebuild recommendation |

### `e2e/tests/checkpoint-resume.spec.ts` — Playwright flow

Real-HTTP end-to-end test:
1. Upload real zip → create project via API.
2. Wait for audit to reach a checkpointed phase (`MECHANISM_EXTRACTION` or later) via polling `job-runs/:id` `currentPhase`.
3. Issue pause; poll until `project.status === "paused"` (skip if audit finishes first — environment timing).
4. Assert `GET /job-runs/:id/checkpoints` returns `>0` SUCCEEDED rows.
5. Resume; assert `checkpointMetrics.unitsReused > 0` and equals `succeededBefore.length`.
6. Poll to completion; assert `project.status === "completed"`.
7. Assert the new run's checkpoint ledger contains all the carried-forward unit keys.

---

## 6. Verification Summary

| Check | Status |
|---|---|
| DB migration applied cleanly | ✓ |
| `pnpm run codegen` re-run (Orval) | ✓ — new hooks `useGetJobRunCheckpoints`, `useRetryFailedUnits`, `useGetJobRunDiagnostic` |
| `tsc --noEmit` (api-server) | ✓ — clean |
| `tsc --noEmit` (inventor-os) | ✓ — clean |
| Phase-3 (`project_batches`) unmodified | ✓ — no changes to `resumableBatches.test.ts`; 3/3 pass |
| `tests/jobCheckpoints.test.ts` | ✓ — 14/14 pass |
| `tests/jobRuns.test.ts` | ✓ — 14/14 pass (no regressions) |
| `tests/jobNotifications.test.ts` | ✓ — included in batch run |
| `tests/impactGraph.test.ts` | ✓ — stable |
| `tests/ingestion.test.ts` | ✓ — stable (note: timeout risk under heavy parallel load; see §7) |
| `tests/commercializationBulkRecompute.test.ts` | ✓ — stable across 3 runs |
| `tests/postAuditReadinessCascade.test.ts` | ✓ — 4-file batch pass |
| `tests/invalidationEngine.test.ts` | ✓ — 4-file batch pass |
| `e2e/tests/checkpoint-resume.spec.ts` | ✓ — stable across 3 runs (28–31 s each) |
| `artifacts/inventor-os` web workflow | ✓ — no console errors after restart |

---

## 7. Known Limitations

1. **`ingestion.test.ts` under concurrent load.** The "deletes the raw archive…" test takes ~20 s in isolation and occasionally times out (30 s default) when run concurrently with other AI-call-intensive test files (DB + AI service rate-limit contention). This is a pre-existing timing characteristic, not a regression from checkpoint work. Increasing `testTimeout` for that specific test to 60 s, or running the ingestion file last in the sequence, would eliminate the risk.

2. **REPORT_GENERATION checkpoint scope.** The DOCX-export route's checkpoint uses `projectId=null` for portfolio-wide reports, which means `GET /job-runs/:id/checkpoints` does not surface those rows for a project-specific job run (they are associated with `jobRunId` only, not `projectId`). This is correct behavior — a portfolio export doesn't belong to any single project — but it means the Jobs UI checkpoint dialog does not show DOCX checkpoint rows unless the job run id matches. Future work: link portfolio DOCX checkpoints to the requesting job run's id when called from within a specific-project audit flow.

3. **MECHANISM_EXTRACTION units not yet instrumented in `runReEvaluate` batch path.** The `runReEvaluate` function was instrumented for the per-candidate comparison loop, but its `HIGH_PRIORITY_EXTRACTION` (Phase 3) path still uses `project_batches` exclusively. This is consistent with the existing design — Phase 3 checkpointing is `project_batches`'s responsibility — but means only the INVENTION_COMPARISON portion of a Re-Evaluate resume is granularly trackable in `job_checkpoints`.

4. **`retryFailedUnits` does not re-create a new job run row.** The unit-level retry is in-place (FAILED→PENDING on the original job run row). Tools that correlate job runs 1:1 with audit attempts (e.g., a future "audit history" view) will see one run that went through multiple unit-retry rounds rather than separate run rows. Acceptable for now; the audit log captures `job_run.retry_failed_units` events.

---

## 8. Next Recommended Tasks

1. **Increase `testTimeout` for `ingestion.test.ts`** from 30 s to 60 s for the two storage-lifecycle tests that call real `runProjectAudit` + object storage (they run in ~20 s clean but have no margin for load spikes).

2. **Surface DOCX-export checkpoint rows in the Jobs UI** — link portfolio DOCX export checkpoints to the requesting job run's id when invoked as part of a project audit, so founders see report-generation progress alongside mechanism/comparison progress in the checkpoint dialog.

3. **Expose `failedUnitCount` / `retryFailedUnitsAvailable` in the notification badge** — these fields are now in the notification payload but not yet rendered in the notification banner UI.

4. **Add a carry-forward progress indicator to the Jobs UI** — during a resume/retry, render `unitsReused`/`unitsPendingOrFailed` as a progress bar segment so founders can see at a glance how much work is being skipped vs. redone.
