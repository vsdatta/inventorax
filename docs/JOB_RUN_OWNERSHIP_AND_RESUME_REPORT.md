# Job Run Ownership, Initiator Attribution, and Resume/Retry/Cancel — Final Report

## 1. Summary

InventoraX OS's analysis pipeline had no concept of "who started this run" and
no way to pause, resume, retry, or cancel a run in flight — only a full restart
via Re-Audit/Re-Evaluate/Analyze-Changes-Only. This work adds a new `job_runs`
ledger layered on top of the existing `projects` table (which remains the
authoritative results record, unchanged for backward compatibility), captures
the initiating user on every execution path, and gives founders/contributors a
"My Jobs" / "Workspace Jobs" UI with cooperative phase-boundary pause, true
resume (new attempt row, same project), retry-failed-stage (with a checkpoint-
compatibility check that falls back to recommending Full Rebuild), and
cooperative cancel — all gated by an explicit authorization matrix and covered
by 15 new automated backend tests plus a two-context Playwright flow.

See `docs/JOB_RUN_OWNERSHIP_AUDIT.md` for the pre-existing-state audit this
work started from.

## 2. Data model: `job_runs`

New table `job_runs` (`lib/db/src/schema/jobRuns.ts`), one row per **execution
attempt**, deliberately finer-grained than `projects` (one row per analysis
**version**). A single project version can accumulate several job_run rows
over its life: the original run, a paused→resumed continuation, a retried
failed stage — each individually attributable to whoever started/controlled
it. `projects.status`/`currentPhase` are kept in lockstep with the active
job_run rather than replaced.

Key columns: `projectId` (FK → `projects.id`, `onDelete: cascade`), `sourceId`,
`initiatedBy` (Clerk user id, or the literal `"SYSTEM"`/`"UNKNOWN"`),
`analysisMode`, `status` (`QUEUED|RUNNING|PAUSED|COMPLETED|
COMPLETED_WITH_WARNINGS|FAILED|CANCELLED`), `currentPhase`/`lastCompletedPhase`,
`progressPercent`, `checkpointData`, cooperative `pauseRequested`/
`cancelRequested` flags, lineage pointers `retryOfJobRunId`/
`resumedFromJobRunId`, terminal timestamps, and `backfilled` (true only for
rows created by the historical-data backfill, so a reconstructed row is always
distinguishable from a live-captured one).

`notifications` gained a nullable `jobRunId` column so job-run-scoped events
can be traced back to the exact attempt that produced them.

The `onDelete: cascade` on `projectId` was added after discovering (via the
full regression suite, see §9) that several existing tests do a raw
`db.delete(projectsTable)` cleanup; without cascade, any project that had ever
had a job_run (now every project, since every creation path creates one) would
fail that delete with a foreign-key violation.

## 3. Migration and backfill

`drizzle-kit push` was used twice (once for `job_runs`, once for the
`notifications.job_run_id` column) — both applied cleanly with no manual SQL.

`artifacts/api-server/src/lib/jobRunBackfill.ts` provides `backfillJobRuns()`:
idempotent, creates a job_run row only for `projects` rows that have zero
existing job_runs, attributes them to `initiatedBy: "SYSTEM"`, sets
`backfilled: true`, and mirrors the **project's own** `createdAt`/`updatedAt`
timestamps rather than "now" (so historical ordering stays correct). Exposed
both as a standalone script (`scripts/backfillJobRuns.ts`, already run once in
dev: **963 created, 0 skipped-as-existing**) and as a FOUNDER-only route
(`POST /api/job-runs/backfill`) for re-running after a production migration.
A regression test (`jobRuns.test.ts`) asserts a second call never duplicates
rows for a project that already has one.

## 4. Initiator capture

Every path that creates a new analysis attempt now creates a job_run with
`initiatedBy = req.userId`:
- `POST /projects` (initial upload/create)
- `POST /projects/:id/reaudit` (Full Rebuild)
- `POST /projects/:id/reevaluate` (Re-Evaluate)
- `POST /projects/:id/analyze-changes` (Analyze-Changes-Only)
- The new `/job-runs/:id/resume` and `/job-runs/:id/retry` control actions

`runProjectAudit`/`runReEvaluate` also handle the legacy case where a
project is re-driven with no job_run at all (e.g. an old code path or a
future caller that forgets) by creating an `UNKNOWN`-initiator fallback row
rather than crashing — this was observed and confirmed correct during the
full regression run (§9), not a bug.

## 5. Pause (cooperative, phase-boundary only)

There is no interrupt-mid-operation mechanism — pausing is **cooperative**.
`syncPhaseAndCheckControl` (`lib/jobRunControl.ts`) is called at every existing
phase transition in `runProjectAudit`/`runReEvaluate`, plus after each batch
inside Phase 3 (`HIGH_PRIORITY_EXTRACTION`) — the one phase with real
per-unit checkpointing (`project_batches`, pre-existing). When a pause request
is honored, the run persists a checkpoint (`lastCompletedPhase` + batch
counts), flips both `job_runs.status` and `projects.status` to `paused`,
records an audit event/notification, and exits cleanly via a dedicated thrown
signal class — never framed as a failure in logs, metrics, or notifications.

`POST /job-runs/:id/pause` just sets `pauseRequested = true` on a
non-terminal job_run; the pipeline itself notices and honors it at the next
boundary. Pausing a terminal job_run (already `COMPLETED`/`FAILED`/etc.)
returns `409`.

## 6. Resume

`POST /job-runs/:id/resume` only accepts a `PAUSED` job_run. It creates a
**new** job_run row (`resumedFromJobRunId` set to the original, immutable
PAUSED row — history is never mutated), reuses the same `projectId`, flips the
project back to `running` **without resetting `currentPhase`**, and
re-invokes `runProjectAudit`.

**Known, stated limitation**: only Phase 3 (`HIGH_PRIORITY_EXTRACTION`)
batches are genuinely skipped on resume, because that is the only phase with
a persisted per-unit checkpoint table (`project_batches`) today. Phases
1–2 (archive inventory, file classification) and 4+ (mechanism extraction,
invention comparison, report generation) honestly **re-run from the start of
that phase** rather than resuming mid-phase — this is safe (idempotent) but
not a true mid-phase checkpoint. Building granular checkpoints for those
phases was out of scope for this pass; see §14 for the recommended follow-up.

## 7. Retry Failed Stage

`POST /job-runs/:id/retry` only accepts a `FAILED` job_run, and only if
`isStageRetryCompatible()` says so: the run must have reached
`HIGH_PRIORITY_EXTRACTION` (i.e. `lastCompletedPhase` is at or past it) or its
`analysisMode` is `re_evaluate` (which starts there by design). If not
checkpoint-compatible, the endpoint returns **409** with a structured body —
`{ error, recommendation: "full_rebuild" }` (or a reupload/re-evaluate
recommendation if the raw archive has since been deleted) — instead of
silently doing a full rebuild behind the caller's back. The frontend surfaces
this as a specific toast ("This run failed too early to retry just the failed
stage — start a Full Rebuild instead.") and the dashboard's failed-project
Retry button now tries stage-retry first, falling back to a genuine Full
Rebuild only on that specific 409 shape.

A successful retry creates a new job_run (`retryOfJobRunId` set to the
original FAILED row) and re-invokes the pipeline, same lineage pattern as
resume.

## 8. Cancel

`POST /job-runs/:id/cancel` uses the same cooperative boundary checks as
pause for a `RUNNING` job. For `QUEUED`/`PAUSED` jobs it cancels
**synchronously** (no pipeline currently running to wait on). Cancelling a
terminal job_run returns 409. Cancel never deletes completed output or
history — only the affected job_run/project rows change status.

## 9. Authorization matrix

Implemented in `artifacts/api-server/src/routes/jobRuns.ts` (`canControl()`):

| Role | View | Control (pause/cancel/resume/retry) |
|---|---|---|
| FOUNDER / ADMIN | any job | any job |
| CONTRIBUTOR / VIEWER | own-initiated jobs (+ read any job by id) | only jobs **they** initiated — 403 otherwise |
| RESEARCH_REVIEWER / PATENT_REVIEWER / ACADEMIC_REVIEWER | own-initiated jobs, **plus** jobs for any project carrying a `FOUNDER_REVIEW_REQUIRED` revision in their own domain (matched via `sourceAnalysisVersion === projectId`) | never — read-only |

`GET /job-runs/:id` (read a single job) is open to any authenticated user;
only the control actions and the `scope=all` list are ownership/role-gated.
`scope=all` ("Workspace Jobs") is FOUNDER/ADMIN only — everyone else gets a
403, surfaced by the UI as an in-place error row rather than a crash.

The reviewer-domain visibility join was not explicitly specified in the
original request text — it's an inference from the existing revision-review
workflow (`contributionRevisionsTable`/`publicationRevisionsTable`) — and was
the one piece of this matrix not covered by the audit's original scope. It
is covered by the "reviewers are read-only" backend test but was not
separately exercised end-to-end in the Playwright flow; flagging this as the
one authorization path with slightly thinner evidence than the rest.

## 10. Frontend: "My Jobs" / "Workspace Jobs"

New page `artifacts/inventor-os/src/pages/jobs.tsx`, routed at `/jobs`, linked
from the sidebar (`ListTodo` icon). Tabbed table (My Jobs / Workspace Jobs)
showing project, status badge, progress bar, initiator, started time, and
per-row action buttons (Pause/Cancel while RUNNING/QUEUED, Resume while
PAUSED, Retry while FAILED, and an always-available History button opening an
audit-trail dialog backed by `GET /job-runs/:id/audit-trail`). Structured 409
error bodies (recommendation, permission errors) are surfaced as toasts
instead of generic failures. The dashboard's existing "Recently failed →
Retry" action was rewired to attempt stage-retry-via-job-run first and only
fall back to a genuine Full Rebuild on the specific full-rebuild-recommended
409.

## 11. API surface

Added to `lib/api-spec/openapi.yaml` and regenerated via orval:
`GET /job-runs` (scope=mine|all, optional `projectId` filter),
`GET /job-runs/:id`, `GET /job-runs/:id/audit-trail`,
`POST /job-runs/:id/{pause,cancel,resume,retry}`,
`POST /job-runs/backfill`. Generated hooks: `useListJobRuns`, `useGetJobRun`,
`useGetJobRunAuditTrail`, `usePauseJobRun`, `useCancelJobRun`,
`useResumeJobRun`, `useRetryJobRun`, `useBackfillJobRuns`.

## 12. Automated test evidence

**Backend (Vitest, real dev Postgres with real seeded role accounts)**:
new `tests/jobRuns.test.ts`, 15 tests, all passing, covering: initiator
capture on project creation; My Jobs vs Workspace Jobs scoping (including a
`projectId` filter); the full authorization matrix (own-job control,
cross-user denial with a real 403 not a silent no-op, FOUNDER/ADMIN
override-any, reviewer read-only); 404 on a nonexistent job run for every
control action; every status-transition guard (can't pause/cancel a terminal
job, can synchronously cancel a QUEUED job, resume only from PAUSED with
correct lineage pointer, retry only from FAILED with the checkpoint-
compatibility branch tested both ways); the audit-trail endpoint; and
backfill idempotency plus its FOUNDER-only route gate.

**Full existing backend suite** (all 36 test files, ~62 s aggregate compute
excluded, run in batches to respect the 5-minute shell timeout) was re-run in
full after these changes:
- One genuine regression was found and fixed during this pass: adding
  `job_runs` (FK to `projects.id`, no cascade) broke any test that directly
  `db.delete(projectsTable)`s a project it created, because that project now
  always has a job_run pointing at it. Fixed by adding `onDelete: "cascade"`
  to the FK and re-pushing the schema; the previously-failing test
  (`phase4Intelligence.test.ts`) now passes (34/34).
- Three **pre-existing, unrelated** flakes were observed and confirmed (via
  `git status` showing zero diff in the affected files, plus reproducing them
  in isolation) to be pollution from the shared dev database growing across
  sessions, not caused by this work: `commercializationBulkRecompute.test.ts`
  (an absolute invention-count assertion drifts as the shared DB accumulates
  fixtures), `impactGraph.test.ts` (symbol-name-matching edge counts, same
  root cause), and `ingestion.test.ts`'s Re-Evaluate poll-race test (already
  documented in project memory as breaking its poll loop on `"queued"` rather
  than a terminal status). None touch job-run code.
- Every other file passed. Full backend and frontend `tsc --noEmit` are clean.

**End-to-end (Playwright, via the testing subagent, Clerk Auth)**: a
two-context flow — a FOUNDER seeding four job_runs (QUEUED/PAUSED/two FAILED
variants) plus a SYSTEM-initiated one on a shared fixture project, and a
separately-signed-in CONTRIBUTOR — verified: My Jobs correctly scoped to only
the caller's own rows; Cancel on a QUEUED row transitions it to CANCELLED;
Resume creates a new, distinctly-labeled ("· resumed") row while the original
PAUSED row remains untouched; Retry on a checkpoint-compatible FAILED row
creates a new ("· retry") row; Retry on a too-early FAILED row is rejected
with the Full-Rebuild-recommendation toast and creates nothing; the audit
trail dialog opens; Workspace Jobs is FOUNDER-visible (including the SYSTEM
row) and CONTRIBUTOR-denied via the in-place error row, not a crash; and a
CONTRIBUTOR can cancel their own job. All steps passed. (Note: because the
seeded fixture sources point at fake object-storage paths, the real
background pipeline that resume/retry re-invokes fails within seconds with an
expected `ObjectNotFoundError` — this is a fixture-data artifact of the test
environment, not a code defect, and was verified against server logs before
being excluded from pass/fail judgment.)

## 13. Acceptance check against the original spec

- [x] `job_runs` table added, layered on `projects` without breaking it
- [x] Every execution path attributes `initiatedBy`
- [x] My Jobs / Workspace Jobs UI with live controls
- [x] True pause at phase boundaries (cooperative, not a hard interrupt)
- [x] Resume as a new attempt against the same project
- [x] Retry Failed Stage with an explicit checkpoint-compatibility gate and
      Full Rebuild fallback recommendation (never silent)
- [x] Cooperative cancel, including synchronous cancel for non-running jobs
- [x] Notifications include and dedupe by job run, and include the initiator
- [x] Full authorization matrix enforced server-side, not just hidden in the UI
- [x] Migration + idempotent backfill for historical projects
- [x] Automated backend test coverage + a passing end-to-end flow

## 14. Known limitations / recommended follow-up

1. **Resume is only a true mid-phase checkpoint for Phase 3.** Phases 1-2 and
   4+ safely but wastefully re-run from their start on resume. A follow-up
   task should add lightweight per-phase checkpoints (e.g. persisting
   per-symbol/per-candidate progress) for `MECHANISM_EXTRACTION` and
   `INVENTION_COMPARISON`, the two most expensive remaining phases.
2. The reviewer-domain visibility rule in the authorization matrix (§9) is an
   inference, not an explicit spec line — worth a founder sign-off that the
   `sourceAnalysisVersion === projectId` join is the intended definition of
   "their domain" before it's relied on further.
3. The three pre-existing test flakes noted in §12 are environmental (shared
   dev DB growing over many sessions) and unrelated to this work; consider a
   follow-up to make those specific assertions relative/scoped rather than
   absolute-count-based.

## 15. Files touched

Schema: `lib/db/src/schema/jobRuns.ts` (new), `schema/index.ts`,
`schema/notifications.ts`. Backend: `lib/jobRunControl.ts` (new),
`lib/jobRunBackfill.ts` (new), `scripts/backfillJobRuns.ts` (new),
`lib/projectAudit.ts`, `lib/jobNotifications.ts`, `routes/jobRuns.ts` (new),
`routes/projects.ts`, `routes/index.ts`. API spec:
`lib/api-spec/openapi.yaml` (+ generated client hooks). Frontend:
`pages/jobs.tsx` (new), `App.tsx`, `components/app-shell.tsx`,
`pages/dashboard.tsx`. Tests: `tests/jobRuns.test.ts` (new, 15 tests).
