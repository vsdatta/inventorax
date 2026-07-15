# Global Founder Revision Inbox — Pre-Build Audit

Date: 2026-07-15

## Purpose

Before writing any code for the Global Founder Revision Inbox, this audit maps
every existing surface that already touches "a revision waiting on a
founder/reviewer decision," so the new feature is a **read/aggregation +
safe-bulk-action layer** on top of what exists, never a parallel data model.

## What already exists (reused, not rebuilt)

| Concern | Existing implementation | Reuse plan |
|---|---|---|
| Contribution revision rows | `contribution_revisions` table (`lib/db/src/schema/contentRevisions.ts`) | Read directly; add one nullable `assignedReviewer` column (same convention as `research_gaps.assignee`) |
| Publication revision rows | `publication_revisions` table (same file) | Read directly; add matching `assignedReviewer` column |
| Approve/reject/restore logic | `artifacts/api-server/src/lib/revisionReview.ts` | Called as-is from bulk actions; never duplicated |
| Per-entity revision listing | `listContributionRevisions`, `listPublicationRevisions` | Superseded for the *global* view by a new unified query, but per-entity routes are untouched |
| Per-entity Revisions dialog | `artifacts/inventor-os/src/components/revisions-dialog.tsx` | Reused verbatim as the "open comparison" action from the inbox |
| Invalidation → revision provenance | `invalidationRecordId` FK on both revision tables, `invalidationRecordsTable` | Used to resolve project attribution and to power "why did this change" links, same pattern as `getChangeIntelligenceSummary` |
| Audit logging | `recordAuditEvent` (`lib/audit.ts`), append-only `audit_events` | Every bulk action still writes one audit event **per affected revision** — never one aggregate event |
| Role gating | `requireRole` (`middlewares/requireRole.ts`), `Role` enum | Reused; FOUNDER implicitly allowed everywhere, matching the rest of the app |
| Deterministic scoring precedent | `commercializationReadinessTable` scoring, `computeContributionRecomputeProposal`'s substantive-reasons logic | Urgency scoring modeled the same way: rule-based factors, never AI |
| Exports pipeline | `exportGenerators.ts` (`generateExport`, `toCsv`, `toMarkdownTable`), `docxGenerators.ts` (`generateDocxReport`), `routes/exports.ts`, `exports` table | Extended with new scopes/report types, not replaced |
| Cross-entity aggregation precedent | `founder-review-queue` route (`routes/founderReview.ts`) | UX precedent (counts + capped lists) but does not cover contribution/publication revisions — inbox is additive to it, not a replacement |
| Test-auth bypass | `middlewares/testAuth.ts`, `tests/helpers.ts` `as()` | Reused for all new authorization tests |

## What will NOT be rebuilt

- Contribution recompute, publication redraft, and the underlying proposal
  logic (`contributionRecompute.ts`, `publicationRedraft.ts`).
- The invalidation engine (`invalidationEngine.ts`).
- The per-entity Change Intelligence panel and its summary function.
- Approve/reject/restore semantics — the inbox's bulk actions only cover the
  safe subset (reject, assign, mark-reviewed, export) and always delegate the
  single-item math to the existing functions above.

## Role taxonomy reconciliation

The directive names four roles (FOUNDER / ACADEMIC_REVIEWER / ADMIN /
VIEWER). The actual `Role` enum is broader: `FOUNDER, ADMIN,
RESEARCH_REVIEWER, PATENT_REVIEWER, ACADEMIC_REVIEWER, CONTRIBUTOR, VIEWER`.
The inbox reconciles this by mirroring the **existing per-entity
authorization boundaries** exactly, rather than inventing new rules:

- Contribution-revision reject: FOUNDER only (matches
  `POST /contribution-revisions/:id/reject`).
- Publication-revision reject: FOUNDER or ACADEMIC_REVIEWER (matches
  `POST /publication-revisions/:id/reject`).
- Reviewer assignment: ADMIN or FOUNDER (new capability, scoped to ADMIN
  per the directive; no existing route to mirror).
- Mark-reviewed-without-approval: any reviewer-tier role (ADMIN,
  RESEARCH_REVIEWER, PATENT_REVIEWER, ACADEMIC_REVIEWER) or FOUNDER — not
  CONTRIBUTOR/VIEWER, since it records a review action.
- Read access (list/summary/export): every authenticated role, matching the
  existing "any authenticated reader can see revision history" comment in
  `researchDna.ts`.
- RESEARCH_REVIEWER and PATENT_REVIEWER have no existing single-item reject
  authority over either revision table, so they remain read + mark-reviewed
  only in the inbox — no new authority is granted beyond what the directive
  or existing code already implies.

## New, additive pieces this build introduces

1. `assignedReviewer` column on both revision tables (nullable, no backfill
   needed).
2. `artifacts/api-server/src/lib/revisionInbox.ts` — unified query,
   deterministic urgency scoring, and filter logic across both revision
   tables.
3. `artifacts/api-server/src/lib/revisionInboxActions.ts` — bulk reject,
   bulk assign, bulk mark-reviewed (each iterates and calls the existing
   single-item functions / a minimal direct update, with one audit event per
   affected row).
4. `GET /revision-inbox`, `GET /revision-inbox/summary`,
   `POST /revision-inbox/bulk-reject`, `POST /revision-inbox/bulk-assign`,
   `POST /revision-inbox/bulk-mark-reviewed` routes.
5. Six new export scopes/report types built from the same unified query.
6. A new "Revision Inbox" top-level page and nav item, with an in-app
   notification badge on the nav item sourced from the summary endpoint
   (no new notification table — the badge is a live read, same pattern as
   `founder-review-queue`'s counts).
