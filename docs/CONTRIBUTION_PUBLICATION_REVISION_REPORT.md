# Contribution Recompute + Safe Publication Redraft

This report documents the closure of the two known gaps in the invalidation
engine (see `docs/INVALIDATION_ENGINE_REPORT.md` and
`docs/CONTRIBUTION_RECOMPUTE_AUDIT.md` for the prior-state audit):

1. `research_contribution` invalidation tickets had no real recompute step —
   the ticket was resolved, but nothing about the contribution itself was
   ever refreshed.
2. `publication_candidate` invalidation tickets were resolved by silently
   *regenerating* the candidate from scratch, which could overwrite a
   founder's own edits to a working title, abstract, or methodology with no
   record that anything had changed.

Both gaps are closed with the same safety pattern: a **revision** — an
immutable proposal with previous/proposed snapshots — that a human reviews
before anything founder-authored is touched.

## 1. Core safety principle

No invalidation-triggered recompute writes prose, contradictions, weakened
evidence, or changed linkage directly onto a live `research_contributions`
or `publication_candidates` row. Those changes always produce a revision
row in `FOUNDER_REVIEW_REQUIRED` (contributions) or `PROPOSED`/review
(publications) status instead. Only clearly safe, deterministic, numeric
fields (`maturityScore`, `publicationReadiness`, `recommendedNextActions`,
`readinessScore`, citation refresh) are ever applied directly to the live
row by the recompute step itself.

The ticket is still marked resolved (`recomputedAt` set) as soon as the
recompute/redraft step has *run* and produced its output — either an
applied numeric update or a created revision — not when a founder later
approves that revision. This preserves the existing invalidation-engine
contract (a ticket means "this was looked at," not "a human signed off")
while adding genuine safety on top for anything substantive.

## 2. Data model — `contentRevisions.ts`

Two new tables share one status vocabulary and shape:

- `DRAFT → PROPOSED / FOUNDER_REVIEW_REQUIRED → APPROVED / REJECTED`, and
  `APPROVED → SUPERSEDED` once restored.
- Each revision stores a full `previousVersion` and `proposedVersion`
  snapshot (not a diff), plus `changedFields`/`unchangedFields`,
  `rationale`, an optional `aiAssistanceDisclosure`, and review metadata
  (`reviewedBy`, `reviewedAt`, `reviewNotes`, `auditEventId`).
- `contributionRevisionsTable` links to `contributionId`;
  `publicationRevisionsTable` links to `publicationCandidateId`. Both
  optionally record the `invalidationRecordId` that triggered them, so a
  revision is always traceable back to *why* it was proposed.

Storing full snapshots (not diffs) means `restore` never has to re-derive
anything — it copies the revision's own recorded `previousVersion` fields
straight back onto the live row.

## 3. Contribution recompute — `contributionRecompute.ts`

`collectContributionSignals` gathers everything that could have changed
since the contribution was last touched: linked inventions
(`contribution_invention_links`), validation records, limitation records,
and evidence assessments (`evidence_assessments`).

`computeContributionRecomputeProposal` classifies the change:

- **Routine (safe to auto-apply):** `maturityScore` (evidence coverage +
  validation count), `publicationReadiness`, `recommendedNextActions`.
- **Substantive (requires review)**, detected deterministically:
  - A **contradiction** — conflicting validation outcomes (opposing
    keywords in `validationRecordsTable.result`) or an `evidence_assessments`
    row with `opposingEvidenceIds` populated.
  - **Weakened evidence** on an already-canonical contribution — a new
    `WEAK`/low-score assessment where the contribution was previously
    reviewed as sound.
  - A **linked-invention change** versus the contribution's previous
    snapshot (an invention added or removed from its support set).

When substantive, an optional AI step (`groundedJsonCompletion`) may
propose a refreshed `mechanismSummary`/`noveltyStatement`, grounded only in
the already-computed deterministic facts above — it is skipped entirely if
the AI Integrations key is unavailable or the model doesn't confirm a real
change. AI never invents the substantive/contradiction judgment itself;
that stays rule-based (consistent with this project's existing
deterministic-scoring convention).

## 4. Publication redraft — `publicationRedraft.ts`

`computePublicationRedraftProposal` diffs the candidate's own recorded
support (`supportingInventionIds`, `evidenceIds`) against the *current*
state of its backing contribution's links and evidence, producing:

- `removedSupport` — evidence/invention ids the candidate currently cites
  that the contribution no longer backs.
- `newSupport` — evidence/invention ids now available that the candidate
  doesn't yet cite.
- A recomputed `readinessScore` (never overwritten directly if support
  changed — only when there's zero drift).
- An optional AI-assisted refresh of `abstract`/`methodology`/
  `validationSummary` prose, grounded in the same removed/new-support facts,
  again skipped if nothing genuinely changed or the AI key is unavailable.

If there is truly zero drift (no removed/new support, no field changes),
the recompute falls back to the pre-existing idempotent
`generatePublicationCandidateForContribution` regenerate path — no revision
is created for a no-op.

## 5. Review actions — `revisionReview.ts`

One shared implementation backs both entity types:

- **Approve** — copies exactly the revision's own `changedFields` from its
  `proposedVersion` onto the live row, marks the revision `APPROVED`,
  records an audit event. Refuses if the revision isn't in a reviewable
  state (already rejected/approved/superseded).
- **Reject** — marks the revision `REJECTED` with optional `reviewNotes`.
  Never touches the live row.
- **Restore** — only valid on an `APPROVED` revision; copies the revision's
  own recorded `previousVersion` fields back onto the live row exactly (not
  re-derived), marks the revision `SUPERSEDED`.

## 6. Invalidation engine integration

`recomputeInvalidatedResearchContributions` and the rewritten
`recomputeInvalidatedPublicationCandidates` (both in `invalidationEngine.ts`)
loop open tickets for their entity type, run the recompute/redraft
function, apply routine fields directly or create a revision, and always
call `markRecomputed`/`markFailed` on the ticket — preserving the existing
"resolve exactly the open tickets, never a full sweep" contract. Both
return a `RevisionRecomputeResult` (`recomputedCount`, `failedCount`,
`entityIds`, plus the new `revisionsProposedCount`, `reviewRequiredCount`,
`revisionIds`).

`getChangeIntelligenceSummary` now also returns `revisionsProposed`,
`reviewRequired`, `approvedRevisions`, `rejectedRevisions` — counted by
tracing revisions back to *this* project's own invalidation tickets via
`invalidationRecordId` (research contributions and publication candidates
are not themselves project-scoped tables, so this is the only accurate way
to attribute a revision to a project).

`POST /projects/:id/process-invalidations` now also runs the contribution
recompute step and returns a `contributions` field alongside the existing
`readiness`/`publications` fields.

## 7. API surface (new routes)

| Route | Method | Access |
|---|---|---|
| `/research-contributions/:id/revisions` | GET | any authenticated reader |
| `/contribution-revisions/:id/approve` | POST | FOUNDER only |
| `/contribution-revisions/:id/reject` | POST | FOUNDER only |
| `/contribution-revisions/:id/restore` | POST | FOUNDER only |
| `/publication-candidates/:id/revisions` | GET | any authenticated reader |
| `/publication-revisions/:id/approve` | POST | FOUNDER only (`publication.approve` is a FOUNDER-only action per the existing role matrix) |
| `/publication-revisions/:id/reject` | POST | FOUNDER or ACADEMIC_REVIEWER |
| `/publication-revisions/:id/restore` | POST | FOUNDER only |

All new schemas/paths were added to `lib/api-spec/openapi.yaml` first and
regenerated via the project's existing orval codegen workflow
(`pnpm run codegen` in `lib/api-spec`) — the zod schemas in `api-zod` and
the react-query hooks in `api-client-react` are generated, not hand-written.

## 8. Frontend

- **Change Intelligence panel** (`project-change-intelligence.tsx`): a new
  "Proposed revisions" section shows proposed/awaiting-review/approved/
  rejected counts, and the "Process now" toast now reports how many
  revisions are waiting on founder review instead of implying everything
  was applied.
- **Research Intelligence → Contributions tab** and **Publication Planner →
  Publications tab**: each row gets a "Revisions" button opening a shared
  `RevisionsDialog` (new `components/revisions-dialog.tsx`) that lists a
  contribution's or candidate's revision history, shows a field-level
  before/after diff sourced directly from the revision's own recorded
  snapshots, and exposes Approve/Reject/Restore actions. A non-FOUNDER user
  can still open and read the history; attempting an unauthorized action
  surfaces the server's 403 as a toast rather than hiding the button
  (simpler, and the backend is the actual authority).

## 9. Authorization boundaries (verified by test, not just code review)

- **FOUNDER**: full access — approve/reject/restore on both entity types.
- **ADMIN**: may trigger `process-invalidations` (already true before this
  change) but cannot approve/reject/restore a revision.
- **ACADEMIC_REVIEWER**: may reject a proposed publication redraft (within
  its existing review authority over publications) but cannot approve or
  restore one, and has no special access to contribution revisions.
- **VIEWER** (and all other roles): read-only — can list revision history,
  cannot mutate any revision.
- Every route requires authentication; unauthenticated requests get 401
  before role checks ever run.

## 10. Testing

Added five new deterministic test files
(`contributionRecompute.test.ts`, `publicationRedraft.test.ts`,
`revisionReview.test.ts`, `revisionRoutes.test.ts`, plus extensions to
`invalidationEngine.test.ts`), covering:

- Routine-only vs. substantive classification for contributions
  (contradiction detection, weakened evidence on a canonical contribution,
  linked-invention change).
- Routine vs. support-drift classification for publication redrafts
  (removed support, new support).
- That `createContributionRevision`/`createPublicationRevision` never
  mutate the live row.
- Approve → live row updated with exactly the changed fields; Restore →
  live row reverted to exactly its previous snapshot (not re-derived);
  Reject → live row untouched; illegal state transitions (e.g. approving an
  already-rejected revision) throw.
- HTTP-level authorization boundaries for all eight new routes across
  FOUNDER/ADMIN/ACADEMIC_REVIEWER/VIEWER and unauthenticated requests.
- `recomputeInvalidatedResearchContributions` ticket resolution and failure
  handling; the `process-invalidations` route's extended response shape.

All new and pre-existing invalidation-engine tests pass. The full backend
suite was run in batches; the only two failures observed
(`impactGraph.test.ts`'s idempotency count assertion, and a flaky 30s
timeout in `uploads.test.ts`'s file-count-limit test that passes in
isolation) are both pre-existing and unrelated to this work, confirmed by
reproducing the `impactGraph` failure on a clean stash of the pre-change
codebase.

**Playwright browser E2E was not run.** This environment's tooling can
capture static screenshots of a running app but has no interactive browser
automation — there is no way to actually click "Sign in", fill a login
form, or drive multi-step UI flows end-to-end here. The Playwright-based
testing subagent referenced in the standing instructions still requires
that same missing capability under the hood for an app gated by a real
Clerk sign-in wall. This is a tooling limitation of the current session,
not a claim that the feature works untested — all business logic and
authorization boundaries are instead covered by the backend integration
tests above, which exercise the same Express routes over HTTP.

## 11. Known limitations / deliberately out of scope

- The Change Intelligence panel's revision counts are scoped to a project
  via its own invalidation tickets' `invalidationRecordId`, not a native
  `projectId` on the revision tables — because contributions and
  publication candidates are genuinely global entities in this schema, not
  project children. A contribution/publication revision created *outside*
  the invalidation flow (there is currently no such path) would not be
  counted by this panel.
- There is no dedicated "all pending revisions across the whole registry"
  inbox — founders review from the Contributions/Publications tables,
  per-entity. A cross-entity review queue is a reasonable follow-up if the
  volume of open revisions grows.
- AI-assisted prose refresh is best-effort and silently skipped (fields
  left unchanged) when the AI Integrations key is unavailable — this
  degrades gracefully rather than blocking the deterministic parts of the
  proposal.

## 12. Files touched

- `lib/db/src/schema/contentRevisions.ts` (new)
- `artifacts/api-server/src/lib/contributionRecompute.ts` (new)
- `artifacts/api-server/src/lib/publicationRedraft.ts` (new)
- `artifacts/api-server/src/lib/revisionReview.ts` (new)
- `artifacts/api-server/src/lib/invalidationEngine.ts`
- `artifacts/api-server/src/routes/{projects,publications,researchDna}.ts`
- `lib/api-spec/openapi.yaml` (+ generated `api-zod`/`api-client-react` output)
- `artifacts/inventor-os/src/components/revisions-dialog.tsx` (new)
- `artifacts/inventor-os/src/pages/{project-change-intelligence,research-intelligence,publication-planner}.tsx`
- Tests: `artifacts/api-server/tests/{contributionRecompute,publicationRedraft,revisionReview,revisionRoutes,invalidationEngine}.test.ts`
