# Job Run Ownership — Existing-State Audit

## 1. Current execution model

There is no job queue and no `extraction_jobs`-style table backing "Analyze
Everything." Every analysis run — full audit, Re-Audit, Re-Evaluate, or
Analyze-Changes-Only — is a **row in `projects`** (`lib/db/src/schema/projects.ts`),
created immutably per version (`rootProjectId`/`previousVersionId`/`versionNumber`
lineage) and driven by a fire-and-forget async function
(`runProjectAudit` / `runReEvaluate` in `artifacts/api-server/src/lib/projectAudit.ts`),
kicked off from `POST /projects/:id/{reaudit,reevaluate,analyze-changes}` and the
initial upload/create path with `void fn(...).catch(...)`.

**Phases** (`PHASES` const, `projectAudit.ts:52-60`), written to `projects.currentPhase`
as the run progresses: `ARCHIVE_INVENTORY → FILE_CLASSIFICATION →
HIGH_PRIORITY_EXTRACTION → MECHANISM_EXTRACTION → INVENTION_COMPARISON →
REPORT_GENERATION → CLEANUP → COMPLETE`. Re-Evaluate skips straight to
`MECHANISM_EXTRACTION` using the retained blob, no ZIP read.

**Existing checkpoint/resume behavior**: a run is treated as `resuming` when
`status === "running" && currentPhase` is already set (`projectAudit.ts:355`) — this
happens today only after a process crash mid-run, there is no user-facing
pause action. The one phase with real, persisted per-unit checkpointing is
`HIGH_PRIORITY_EXTRACTION`: each batch's AI-extraction result is written to
`project_batches` (`lib/db/src/schema/projectBatches.ts`) and a resumed run skips
batches already marked `succeeded`, reusing their `sha256`/`textSample`/`dbApiSignals`
instead of re-fetching/re-hashing. Phases before it (ZIP inventory) are cheap and
always redone; phases after it (mechanism extraction, invention comparison, report
generation) have no sub-phase checkpoint table and are not currently individually
resumable — a resume today re-executes them from scratch, which is safe (idempotent)
but not "skip completed work."

**Retry today**: there is no per-phase retry. The only two backend actions are (a)
crash-resume, described above (only reachable if the process happens to die while
`status="running"`), and (b) starting an entirely new project version via
`/reaudit` (`full_rebuild`, re-reads everything) or `/analyze-changes`
(`changes_only`, reuses unchanged files by CRC32 against the previous version).
The frontend's "Retry" affordance on a failed project is literally a Re-Audit call.

**Analyze Everything** (`artifacts/inventor-os/src/pages/dashboard.tsx`) is a client-side
loop: for each source without a project it calls create-project; for each project whose
`sourceHashAtAnalysis` differs from the source's current hash it calls
`/analyze-changes`. It is not itself a server-side batch/job entity — there is no row
anywhere representing "the Analyze Everything run that started 6 projects together."

## 2. Roles, auth, and the ownership gap

Roles (`lib/db/src/schema/roles.ts`): `FOUNDER, ADMIN, RESEARCH_REVIEWER,
PATENT_REVIEWER, ACADEMIC_REVIEWER, CONTRIBUTOR, VIEWER`. `requireAuth` populates
`req.userId` from Clerk and JIT-provisions a `users` row. `requireRole(allowed)`
always additionally admits `FOUNDER` regardless of the list passed in.

**There is no ownership/initiator column anywhere in the project/audit schema.**
`projects` has no `initiatedBy`. The only per-user attribution that exists today is
`audit_events.actorUserId`, written on request-scoped actions (e.g. "user X clicked
Re-Audit") but never propagated into the async job itself or read back by anything.
This is exactly the gap `jobNotifications.ts` already documents as a known limitation
(recipients are role-based only: `FOUNDER`+`ADMIN` always, reviewer roles added only
when a run produces founder-review-required items; `CONTRIBUTOR`/`VIEWER` get nothing).

## 3. What this task adds vs. what it must not touch

Per the brief, the existing `notifications` table, notification center, toasts, nav
badge, dashboard recent-completions card, audit-event log, and Revision Inbox
integration are reused, not rebuilt. This task adds a new `job_runs` table as the
canonical **ownership + lifecycle** record layered on top of the existing `projects`
execution/results record, without removing `projects.status`/`currentPhase` (backward
compatibility during the transition). See
`docs/JOB_RUN_OWNERSHIP_AND_RESUME_REPORT.md` for the resulting design, honest resume
scoping, and test evidence.
