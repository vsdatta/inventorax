# Global Founder Revision Inbox — Implementation Report

Date: 2026-07-15

## 1. Summary

The Global Revision Inbox is a new founder-facing surface that aggregates every pending
contribution revision and publication redraft revision across the whole workspace into
one feed, with rich filters, deterministic urgency scoring, safe bulk actions, live
notification counts, and DOCX/CSV/JSON/Markdown exports. It is purely a read/aggregation
and safe-bulk-action layer over the existing `contribution_revisions` and
`publication_revisions` tables — no new revision tables, no parallel approve/reject
logic, and no changes to how a single revision is computed, approved, restored, or
audited.

## 2. What was built

- **Audit document**: `docs/GLOBAL_REVISION_INBOX_AUDIT.md` — inventory of what already
  existed (per-entity Revisions dialogs, contribution recompute, publication redraft,
  invalidation engine, role middleware, audit log) and the explicit boundary of what this
  feature must not rebuild.
- **Backend aggregation library** (`artifacts/api-server/src/lib/revisionInbox.ts`):
  loads both revision tables, normalizes them into one `RevisionInboxItem` shape, resolves
  project attribution via the existing invalidation-ticket → project link, and computes a
  deterministic urgency level (`CRITICAL`/`HIGH`/`MEDIUM`/`LOW`) with human-readable reasons
  from real fields only (status, rationale keywords, removed-support arrays, changed
  invention ids, age in days). A rich filter function and a live summary aggregator
  (`summarizeRevisionInbox`) sit on top of the same normalized items.
- **Bulk actions library** (`artifacts/api-server/src/lib/revisionInboxActions.ts`):
  bulk reject, bulk assign reviewer, and bulk mark-reviewed-without-approval. Deliberately
  excludes bulk approve/restore/overwrite — those remain single-item, founder-deliberate
  actions in the existing `revisionReview.ts`. Bulk reject re-dispatches to the exact same
  per-kind reject functions the single-item routes use, so a mixed batch enforces the same
  authorization per item and can partially succeed. Every successful bulk action writes
  one audit event per affected row (not one aggregate event).
- **Routes** (`artifacts/api-server/src/routes/revisionInbox.ts`): `GET /revision-inbox`
  (list + filters), `GET /revision-inbox/summary` (live counts), `POST
  /revision-inbox/bulk-reject`, `POST /revision-inbox/bulk-assign`, `POST
  /revision-inbox/bulk-mark-reviewed`.
- **Schema addition**: one nullable `assignedReviewer` text column added to both
  `contribution_revisions` and `publication_revisions` (migration pushed to dev DB). This
  is the only schema change; it is purely advisory metadata and never gates
  approve/reject/restore authorization.
- **Exports**: six new export scopes wired into the existing exports pipeline (no new
  export mechanism) — `revision_inbox_summary`, `pending_contribution_revisions`,
  `pending_publication_revisions`, `contradiction_review`, `weakened_evidence_report`,
  `revision_decision_audit`. Each is available as CSV/JSON/Markdown (via
  `exportGenerators.ts`) and as a DOCX report (via `docxGenerators.ts`, reusing the same
  normalized inbox data). They also appear in the main Exports page's DOCX report picker,
  alongside the inbox page's own quick-export dialog.
- **Frontend page** (`artifacts/inventor-os/src/pages/revision-inbox.tsx`): summary cards,
  status/kind/urgency toggle filters, contradiction/weakened-evidence/linked-invention-change
  checkboxes, reviewer filter, a selectable item list with per-item urgency/status/flag
  badges and "why" urgency reasons, bulk-action dialogs (reject/assign/mark-reviewed/export),
  and per-row detail via the existing `ContributionRevisionsDialog`/`PublicationRevisionsDialog`
  components (unchanged) so approve/reject/restore/compare behavior is identical to today.
- **Navigation**: a new "Revision Inbox" item in the sidebar (`app-shell.tsx`) with a live
  notification badge polling `GET /revision-inbox/summary` every 60s — no new notifications
  table, the badge is just `totalPending` from the same live summary the page uses.

## 3. What was explicitly NOT rebuilt (per directive)

- Contribution recompute (`contributionRecompute.ts`) and publication redraft
  (`publicationRedraft.ts`) — unchanged.
- The `contribution_revisions`/`publication_revisions` tables — unchanged except for the
  one additive `assignedReviewer` column.
- Approve/restore logic (`revisionReview.ts`) — unchanged; single-item approve/restore
  still requires opening the reused Revisions dialog and remains founder-deliberate.
  Reject is reused, not reimplemented — bulk reject calls the same functions.
  The invalidation engine, Change Intelligence panel, per-entity Revisions dialogs,
  role middleware (`requireRole`/`loadRole`), and the audit log/event schema —
  all unchanged and reused as-is.

## 4. Deterministic urgency scoring

Urgency is computed entirely from real, already-recorded fields — never an AI judgment
call (consistent with existing scoring conventions elsewhere in this app):

- `FOUNDER_REVIEW_REQUIRED` + contradiction detected in rationale → `CRITICAL`
- `FOUNDER_REVIEW_REQUIRED` + weakened evidence → `CRITICAL`
- `FOUNDER_REVIEW_REQUIRED` alone → `HIGH`
- `PROPOSED` + weakened evidence or linked invention change → `HIGH`
- `PROPOSED` alone → `MEDIUM`
- `DRAFT` or resolved (`APPROVED`/`REJECTED`/`SUPERSEDED`) → `LOW`
- Any pending item older than 14 days is bumped exactly one level (never manufactures a
  `CRITICAL` from age alone, and never bumps past `CRITICAL`).

Every item carries `urgencyReasons: string[]` explaining exactly why it landed at that
level, so the UI never has to re-derive or guess the "why."

## 5. Authorization matrix

| Action | Allowed roles | Notes |
|---|---|---|
| Read inbox / summary | Any authenticated role | Matches existing per-entity revision-list routes |
| Bulk reject — contribution items | FOUNDER only | Same as single-item contribution reject |
| Bulk reject — publication items | FOUNDER or ACADEMIC_REVIEWER | Same as single-item publication reject |
| Bulk assign reviewer | ADMIN or FOUNDER | Advisory only; never gates other actions |
| Bulk mark-reviewed (no approval) | ADMIN, RESEARCH_REVIEWER, PATENT_REVIEWER, ACADEMIC_REVIEWER, or FOUNDER | Leaves `status` untouched |
| Bulk approve / bulk restore / bulk overwrite | **Not implemented** | Explicitly out of scope per directive |

A mixed-kind batch (e.g. a founder rejecting both contribution and publication items in
one call, or an ACADEMIC_REVIEWER rejecting a batch containing both kinds) is evaluated
per item — some items can succeed while others fail with a specific reason, exactly the
`BulkActionResult { succeeded, failed, outcomes[] }` shape the frontend renders as a
per-item toast.

## 6. Audit integrity

Every successful bulk action records one audit event per affected row via the existing
`recordAuditEvent`/append-only `audit_events` table — bulk reject reuses the existing
per-item reject functions' own audit writes; bulk assign and bulk mark-reviewed each add
one `*.reviewer_assigned` / `*.marked_reviewed` event per row. No aggregate/batch-level
audit event is created — the granularity in the audit log is identical to doing the same
actions one at a time.

## 7. Tests

`artifacts/api-server/tests/revisionInbox.test.ts` — 22 tests, all passing:

- Auth is required for list/bulk-reject.
- Listing returns both kinds; status/kind filters work; ordering is by urgency.
- Pure filter-combination tests (`applyRevisionInboxFilters`) for AND semantics and
  `minAgeDays`.
- Live summary counts match `summarizeRevisionInbox` computed directly from
  `getAllRevisionInboxItems` (proves it's a live read, not a stored notification).
- Bulk reject: FOUNDER succeeds across both kinds; VIEWER fails everything with a reason;
  a mixed batch as ACADEMIC_REVIEWER partially succeeds (publication ok, contribution
  fails); one audit event is recorded per successfully rejected item.
- Bulk assign: ADMIN and FOUNDER succeed; ACADEMIC_REVIEWER is forbidden; assignment does
  not grant approve rights (an ADMIN who just got assigned still cannot approve a
  contribution revision — FOUNDER-only).
- Bulk mark-reviewed: RESEARCH_REVIEWER succeeds and leaves `status` untouched while
  setting `reviewedBy`/`reviewNotes`; VIEWER and CONTRIBUTOR are forbidden.
- Empty-inbox summary returns all-zero counts.
- All 6 new export scopes generate successfully (CSV/JSON path) and the DOCX report path
  for `revision_inbox_summary` generates successfully.

Existing regression suites re-run and passing: `genericExportDocx`, `exportMatrix`,
`docxEmptyDataWarning`, `exportSparseDataWarning`, `revisionReview`, `revisionRoutes` (29
tests) — confirms the export pipeline and single-item revision routes were not disturbed.
(The full backend suite exceeds the tool's per-command runtime; the targeted regression
set covers every file this feature touched or depends on.)

**E2E (Playwright testing subagent, Clerk programmatic sign-in)**: verdict `success`.
Signed in as a fresh Clerk user (JIT-provisioned as FOUNDER, the app's default role),
navigated to `/revision-inbox`, confirmed the page, summary cards, and nav badge render;
confirmed `GET /revision-inbox` and `/revision-inbox/summary` return 200 while
authenticated; toggled a status filter with no errors; selected a row and confirmed the
three bulk-action buttons updated to show a count of 1; opened and closed the reused
contribution-revision detail dialog; opened the Export dialog, chose the "Inbox summary"
JSON scope, and submitted it successfully. One minor verification gap noted by the tester:
it could not visually re-capture the success toast text before it auto-dismissed — this is
a screenshot-timing limitation of the tester, not a functional defect (the export request
itself returned successfully in both this run and the backend test suite).

## 8. Verification pass

- `pnpm --filter @workspace/api-server run typecheck` — clean.
- `pnpm --filter @workspace/inventor-os run typecheck` — clean (required extending the
  Exports page's DOCX report picker to cover the 6 new `DocxExportInputReportType` enum
  members introduced by this feature, since the type is now exhaustive across both pages).
- Both `artifacts/inventor-os` and `artifacts/api-server` workflows restarted cleanly, no
  new errors in workflow or browser console logs beyond the expected 401s from
  unauthenticated dev-curl traffic.
- Static screenshot of `/revision-inbox` shows the expected Clerk sign-in wall (no session
  cookie in a screenshot-only tool) — deeper visual verification was done through the
  Playwright testing subagent instead, which can sign in.

## 9. Files changed

- `docs/GLOBAL_REVISION_INBOX_AUDIT.md` (new)
- `docs/GLOBAL_REVISION_INBOX_REPORT.md` (new, this file)
- `lib/db/src/schema/contentRevisions.ts` — added `assignedReviewer` column to both tables
- `lib/api-spec/openapi.yaml` — new schemas/paths for the inbox, bulk actions, extended
  `DocxReportCounts` and `DocxExportInput.reportType`, extended `ExportInput.scope`
- `artifacts/api-server/src/lib/revisionInbox.ts` (new)
- `artifacts/api-server/src/lib/revisionInboxActions.ts` (new)
- `artifacts/api-server/src/routes/revisionInbox.ts` (new) + registered in
  `artifacts/api-server/src/routes/index.ts`
- `artifacts/api-server/src/lib/docxGenerators.ts` — 6 new report builders
- `artifacts/api-server/src/lib/exportGenerators.ts` — 6 new export scopes
- `artifacts/api-server/tests/revisionInbox.test.ts` (new, 22 tests)
- `artifacts/inventor-os/src/pages/revision-inbox.tsx` (new)
- `artifacts/inventor-os/src/pages/exports.tsx` — extended DOCX report picker
- `artifacts/inventor-os/src/components/app-shell.tsx` — nav item + live badge
- `artifacts/inventor-os/src/App.tsx` — route registration
- Generated files (`lib/api-zod/src/generated/*`, `lib/api-client-react/src/generated/*`)
  regenerated via orval — not hand-edited.

## 10. Known limitations / deliberate scope cuts

- No bulk approve/restore/overwrite — by directive, these stay single-item and
  founder-deliberate.
- No new notifications table — the nav badge and summary cards are a live read on every
  poll, not a persisted, dismissible notification. If a future task wants
  per-founder "seen/unseen" state, that would need a small new table; today everything is
  derived from existing data.
- The Playwright tester could not capture the export success toast's exact text before it
  auto-dismissed (cosmetic verification gap only — the underlying request succeeded in
  both the live E2E run and the backend test suite).

## 11. Rollback

Everything here is additive: one nullable column, new files, new routes, new export
scopes, and a new page/nav-item. Reverting is safe by simply removing the new
files/routes/nav-item; the `assignedReviewer` column can be left in place harmlessly if a
partial rollback is preferred, or dropped in a follow-up migration.

## 12. Exact next recommended task

**Task #10 — "Let users know when 'Analyze Everything' finishes, not just starts."**
This is the closest-adjacent proposed task to what was just built: both are about closing
a visibility gap between "something happened in the backend" and "the founder actually
finds out." The Revision Inbox now gives founders a live, on-demand feed for revisions;
Task #10 would close the equivalent gap for long-running audit jobs (today they likely
only get a start confirmation), and could reuse the same "live summary read, no stored
notification table" pattern established here — poll a job-status endpoint and surface a
completion toast/badge — rather than introducing a new notification mechanism.
