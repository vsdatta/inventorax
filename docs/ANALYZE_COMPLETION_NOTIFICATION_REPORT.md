# Analyze Everything — Completion Notifications

Status: **shipped**. This document is the honest record of what was built, how it was
verified, and what is explicitly out of scope for a follow-up task.

## 1. Existing-state audit (what this builds on)

Before writing any code, the current system was confirmed to be a **single shared
workspace with global roles** — there is no per-project ownership column anywhere in
the schema. Roles are `FOUNDER, ADMIN, RESEARCH_REVIEWER, PATENT_REVIEWER,
ACADEMIC_REVIEWER, CONTRIBUTOR, VIEWER`, and `requireRole([...])` always implicitly
admits `FOUNDER` regardless of the list passed to it.

"Analyze Everything" jobs are not a job queue — they are rows in `projects`
(`status: queued|running|completed|completed_with_warnings|failed`), driven by
fire-and-forget async functions (`runProjectAudit`, `runReEvaluate`) kicked off from
the `POST /projects/:id/{reaudit,reevaluate,analyze-changes}` routes. `ANALYSIS_PAUSED`
and `ANALYSIS_CANCELLED` are modeled as event types for forward-compatibility, but
**no code path can currently produce them** — there is no pause/cancel button and no
partial-completion state machine. No fake Cancel/Pause UI was built to compensate; see
§8.

## 2. Data model

New `notifications` table (`lib/db/src/schema/notifications.ts`):

- One row per **recipient** per **job transition** — never one row shared across users.
- `eventType`: `ANALYSIS_COMPLETED | ANALYSIS_COMPLETED_WITH_WARNINGS | ANALYSIS_FAILED
  | ANALYSIS_PAUSED | ANALYSIS_CANCELLED | FOUNDER_REVIEW_REQUIRED`.
- `payload` (jsonb): a **measured-only** snapshot taken at emit time — project name,
  duration, files processed/skipped, candidates found, evidence created, duplicate
  matches, founder-review counts, report path, error message. Nothing here is
  recomputed later; the source of truth stays the `projects` row and its
  `audit_events` row.
- `auditEventId`: FK-by-convention (no DB constraint, matching the rest of this schema)
  to the exact `audit_events` row this notification summarizes — traceability without
  duplicating facts.
- `dedupeKey` (unique) = `` `${auditEventId}:${recipientUserId}` ``. Inserts use
  `ON CONFLICT DO NOTHING`. This is enforced at the database level, not by caller
  discipline — calling the emit function twice, or from a retried request, can never
  create a duplicate row for the same person and the same transition.
- `seenAt` / `dismissedAt`: durable read/dismiss state, independent columns so
  "dismissed but never opened" and "read but not dismissed" are both representable.

## 3. Where notifications are emitted

Three finalization points in `artifacts/api-server/src/lib/projectAudit.ts`, each
**after** the terminal status write and **after** `runPostAuditCascade` (so the
founder-review count reflects any revisions the cascade itself opened):

1. Full audit success/warnings path (`runProjectAudit`, happy path).
2. Full audit failure path (`runProjectAudit`, catch block) — captures the failure
   message into the payload.
3. Re-Evaluate completion (`runReEvaluate`).

Each call is wrapped in `.catch()` that only logs — a notification-emission failure
can never fail the underlying job or leave a project stuck in a non-terminal status.

## 4. Recipients — and the one place this deviates from the literal spec

The spec asked for notifications to go to "whoever initiated the job" plus interested
roles. **The schema has no initiator/owner column on `projects`** — every audit ever
run in this workspace is anonymous by author. Given that constraint, recipients are
role-based, not initiator-based:

- `FOUNDER` and `ADMIN` always receive every completion/failure notification —
  they are the operational roles for the whole workspace.
- `RESEARCH_REVIEWER`, `PATENT_REVIEWER`, `ACADEMIC_REVIEWER` are added **only** when
  the run produced at least one `FOUNDER_REVIEW_REQUIRED` revision-inbox item, since
  that's the one class of event they need to act on.
- `CONTRIBUTOR` and `VIEWER` receive **no** job-completion notifications today. This is
  a known, documented limitation (§8), not a silent drop — the alternative was
  fabricating a per-initiator concept that doesn't exist anywhere else in the app.

## 5. Revision Inbox integration

Rather than emitting one notification per revision on top of the completion
notification, `emitJobCompletionNotification` looks up how many
`FOUNDER_REVIEW_REQUIRED` revision-inbox items resulted from the run
(`getAllRevisionInboxItems` + `applyRevisionInboxFilters`, scoped to the project) and,
if that count is > 0, **overrides** the event type to `FOUNDER_REVIEW_REQUIRED` with
the count (and CRITICAL/HIGH urgency breakdown) embedded in the payload. The lookup is
wrapped in try/catch — a Revision Inbox query failure degrades to the base outcome
event rather than blocking the notification.

## 6. API surface

`GET /api/notifications` (filters: `eventType`, `projectId`, `status`
[`unread|read|dismissed|all`], `since`, `limit`), `GET /api/notifications/summary`,
`POST /api/notifications/:id/read`, `POST /api/notifications/mark-all-read`,
`POST /api/notifications/:id/dismiss`, `POST /api/notifications/:id/reopen`. Every
route is scoped by `WHERE recipientUserId = req.userId` — recipients were decided once,
at emit time, so there is no separate role check on read; a user simply cannot see or
mutate another user's rows (verified in tests, §9).

Result/report links reuse the existing `GET /api/storage/objects/*path` route (already
auth-gated, shared-corpus model, no new signed-URL logic) and the same URL-construction
convention already used on the Exports page.

## 7. Frontend

- **Notification bell** (`components/notification-center.tsx`), mounted in the app
  shell header next to the logo. Polls `/notifications/summary` and the unread feed
  every 15s; shows an unread-count badge; opens a dropdown with the last 30
  notifications, mark-all-read, per-item dismiss/reopen, and contextual links (view
  project, open Revision Inbox when review is required, download report, retry/view
  error for failed runs).
- **Toasts**: the bell diffs the unread feed against the previous poll's id set and
  fires a toast only for notifications that are *new since the component mounted* —
  it deliberately does not replay a backlog of pre-existing unread notifications as
  toasts when a user simply opens the app.
- **Dashboard "Recent completions" card** (`pages/dashboard.tsx`), separate from the
  bell dropdown, surfaces the last 5 notifications inline so a founder doesn't have to
  open the bell to see what just finished.
- Recovery actions only link to capability that genuinely exists: "View project" /
  "View error details" (project detail page shows `project.error` /
  `rejectionReason`), "Retry" (re-audit), "Open Revision Inbox". No Cancel button and
  no "resume from checkpoint" action were added — see §8.

## 8. Known limitations (explicit, not silent)

- **No pause/cancel capability.** `ANALYSIS_PAUSED`/`ANALYSIS_CANCELLED` event types
  exist in the schema for forward compatibility, but nothing in the audit pipeline can
  currently produce them. No UI trigger for these was built because it would be fake.
- **CONTRIBUTOR/VIEWER get no per-initiator notifications**, because no initiator
  column exists on `projects` (§4). Adding real "jobs I started" notifications for
  those roles requires a schema change (an `initiatedBy` column) — flagged as the
  natural next task.
- **"Retry" always means a full Re-Audit**, not a resume from the exact failed phase.
  The audit pipeline supports resuming an in-flight `running` job with existing
  `currentPhase`, but a *failed* job has no resumable checkpoint concept — retry always
  starts a fresh full rebuild via the existing Reaudit endpoint.
- **Report links only appear when `reportObjectPath` is already set** at the time the
  notification is emitted; if a report is generated asynchronously afterward, the
  notification payload will not pick it up retroactively (this mirrors how the Exports
  page already works — no export-completion webhook exists to update older rows).

## 9. Verification performed

- **Schema**: `drizzle-kit push` applied cleanly; `notifications` table exists in the
  dev database with a unique `dedupeKey`.
- **OpenAPI + codegen**: `pnpm run codegen` regenerated Zod types and React Query hooks
  (`useListNotifications`, `useGetNotificationsSummary`,
  `useMarkNotificationRead`, `useMarkAllNotificationsRead`, `useDismissNotification`,
  `useReopenNotification`) with no manual patching.
- **Backend typecheck** (`tsc --noEmit` for `@workspace/api-server`): clean.
- **Frontend typecheck** (`tsc --noEmit` for `@workspace/inventor-os`): clean.
- **New backend tests** (`artifacts/api-server/tests/jobNotifications.test.ts`, 7
  tests, all passing against the real dev Postgres instance used by this test suite):
  - Completed runs fan out to `FOUNDER`+`ADMIN` (and never to `CONTRIBUTOR`/`VIEWER`).
  - Calling `emitJobCompletionNotification` three times for the same audit event
    creates exactly the same row count as calling it once (idempotent dedupe).
  - Failure notifications carry the error message in the payload.
  - Warning notifications use `ANALYSIS_COMPLETED_WITH_WARNINGS` and carry the skipped
    file count.
  - `GET /api/notifications` requires auth (401 without it) and is scoped per user —
    a viewer never sees a founder's notification rows.
  - Mark-read is rejected (404) when attempted by a user who isn't the recipient.
  - The full read → dismiss → reopen lifecycle round-trips correctly through the API.
  - `mark-all-read` marks every unread row for the caller and reports an accurate
    count; the summary endpoint reflects zero unread afterward.
- **Regression pass**: re-ran every existing test file that exercises the audit
  pipeline (`analyzeChangesOnly`, `codeIntelIncremental`, `codeSymbolTaxonomy`,
  `defaultExcludeList`, `postAuditReadinessCascade`, `resumableBatches`,
  `sourceChangeEvents`, `sourceLifecycle`, `uploads`, `ingestion`,
  `scalableIngestion`) — all passed except one pre-existing flaky test, described
  below. The full suite could not be run in one pass because it already exceeds the
  environment's command timeout even without this change; it was run in batches
  instead.
- **Pre-existing flaky test found (not a regression from this work)**:
  `ingestion.test.ts` → *"Re-Evaluate succeeds using retained intelligence after the
  raw archive has been deleted"*. Its polling loop breaks on `status !== "running"`,
  which is also true of the initial `"queued"` state before the fire-and-forget job
  has had a chance to run — a genuine race in the test, unrelated to notification
  code (confirmed by reading the diff: the re-evaluate status-write ordering is
  unchanged by this feature). Reproduced failing 2 of 3 isolated re-runs and passing
  once, confirming it is a pre-existing race rather than something this change broke.
  Worth a follow-up fix to the test's poll condition.
- **Manual verification**: took a live screenshot of the running app (sign-in gate is
  intact and unaffected); confirmed both workflows restart cleanly with the new code
  and serve requests without errors in their logs after codegen.
- Full interactive Playwright-style click-through of the authenticated flow (sign in →
  trigger Analyze Everything → watch the bell → mark read → refresh → confirm
  persistence) was **not** run — there is no interactive browser automation tool in
  this environment, only capture-only screenshots and the backend test-auth bypass
  used above. The API-level tests above exercise the same code paths the UI calls.

## 10. Recommended next task

Add an `initiatedBy` column to `projects` (or a lightweight `job_runs` table) so
`CONTRIBUTOR`/`VIEWER` can receive notifications for jobs they personally started,
closing the one gap called out in §8.
