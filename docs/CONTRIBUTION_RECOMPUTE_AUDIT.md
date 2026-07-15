# Contribution Recompute + Safe Publication Redraft — Current-State Audit

## 1. What exists today

- `research_contributions` (`lib/db/src/schema/researchDna.ts`): the doctoral-level
  "what does this contribute to knowledge" record. Fields split cleanly into
  **founder-owned** (title, mechanismSummary, noveltyStatement,
  differentiationFromConventional, limitations — all hand-authored prose) and
  **computed** (`maturityScore`, `publicationReadiness`, `recommendedNextActions`)
  which nothing currently recomputes after creation — they are set once at
  creation time and never refreshed, which is exactly the gap this task closes.
- `contribution_invention_links`: many-to-many contribution↔invention join,
  already used by the impact graph and publication generator.
- `evidenceIds` (text array on the contribution row) — the contribution's own
  evidence citations; no join table.
- `validation_records`, `limitation_records`: per-contribution rows, already
  linked by `contributionId`.
- `publication_candidates` (`lib/db/src/schema/academicPlans.ts`): generated
  once from an approved contribution (`generatePublicationCandidateForContribution`),
  `approvalStatus: draft|founder_approved|rejected`. **No revision history —
  the row is mutated in place if regenerated**, which is precisely the
  "silent overwrite" risk section 4 of the prompt asks to close.
- Contribution approval flow (`routes/researchDna.ts` `PATCH /research-contributions/:id`):
  founder-gated (`action === "approve"|"reject"` requires `req.userRole === "FOUNDER"`
  even though the route itself is only gated to `RESEARCH_REVIEWER`+). On approve,
  automatically drafts a publication candidate. Every decision is logged to
  `research_decisions` (previousState/newState/rationale/finalDecisionMaker) —
  this is the existing founder-gated review pattern (see memory:
  founder-gated-invention-promotion) and the new revision model should follow
  the same shape, not invent a new one.
- `evidence_assessments` (`lib/db/src/schema/evidenceQuality.ts`): generic,
  reusable transparent scoring table keyed by `entityType`/`entityId` — already
  supports `entityType: "research_contribution"`. This is the correct home for
  "evidence coverage" scoring; no new table needed for that piece.
- Invalidation engine (Phase 5, prior session, **not rebuilt**):
  `invalidateFromChangeSet` already opens `research_contribution` invalidation
  tickets whenever the impact graph finds a contribution citing changed
  evidence. Today those tickets are opened but **never resolved** — there is
  no recompute function for `research_contribution`, so they accumulate as
  permanently "waiting". This is gap #1 from the prompt.
- `audit_events` (append-only) and `research_decisions` (previous/new state +
  rationale) are the two existing history primitives. Any new revision model
  reuses both rather than inventing a third log.
- Roles (`lib/db/src/schema/roles.ts`): `FOUNDER`, `ADMIN`, `RESEARCH_REVIEWER`,
  `PATENT_REVIEWER`, `ACADEMIC_REVIEWER`, `CONTRIBUTOR`, `VIEWER` already exist —
  `ACADEMIC_REVIEWER` and `VIEWER` needed by this task are not new roles.
  `publication.approve` is already in `FOUNDER_ONLY_ACTIONS`.

## 2. What is missing (the real gap)

1. **No recompute function for `research_contribution` invalidation tickets.**
   `recomputeInvalidatedReadinessScores` and
   `recomputeInvalidatedPublicationCandidates` exist; there is no
   `recomputeInvalidatedResearchContributions`. Tickets of this entity type
   open and never close — confirmed by reading `invalidationEngine.ts` (only
   two of the three tracked entity types have a resolver).
2. **No contradiction detection anywhere in the codebase** (grep for
   "contradiction" across `artifacts/api-server/src` and `lib/db/src/schema`
   returns nothing). This has to be built new, grounded in real evidence
   comparison — not invented as a cosmetic flag.
3. **No revision model for contributions or publication candidates.** Both
   entities are mutated in place today. There is no "proposed vs. approved"
   distinction, no diff, no restore. This is the core of prompt sections 3–4.
4. **No "founder review required" status with real triggering rules.**
   `reviewStatus` on contributions is `pending_review|canonical|rejected` —
   flat, no distinct "needs re-review because something changed" bucket, and
   no logic anywhere decides when review is "required" vs. optional.
5. Publication candidates have no re-draft path at all — the only way to
   change one today is `generatePublicationCandidateForContribution`'s
   idempotent no-op on an existing row (it returns the current row unchanged
   if one already exists, per its own doc comment) or a raw PATCH (which does
   not exist as a route). There is no code path today that could accidentally
   overwrite founder-edited prose — but there's also no code path to refresh
   a stale draft at all, so "safe redraft" must be built from scratch, not
   just hardened.

## 3. Field classification for `research_contributions`

| Field | Owner | Recompute policy |
|---|---|---|
| `title`, `mechanismSummary`, `noveltyStatement`, `differentiationFromConventional`, `limitations` | Founder-authored prose | Never auto-overwritten. A recompute may *propose* a refreshed version in a revision row; only a founder/reviewer approval promotes it to the live field. |
| `evidenceIds` | Mixed (founder can add citations; system can propose additions when new evidence links in) | Safe to auto-append newly-linked evidence IDs; never auto-remove one the founder added. Removal must go through a reviewed revision. |
| `maturityScore`, `publicationReadiness`, `recommendedNextActions` | Fully computed | Safe to refresh automatically from live evidence/validation/mechanism data — same "deterministic, explainable" convention as commercialization-readiness (see memory: deterministic-scoring-over-ai). |
| `reviewStatus`, `reviewedBy`, `reviewedAt` | Founder/reviewer-owned | Never touched by recompute. A recompute can only request review (via a new revision's status), never set `canonical`/`rejected` itself. |
| `autoSuggested`, `suggestionRationale`, `confidence` | System-set at creation | Not touched by recompute (they describe original generation, not current state). |

## 4. Field classification for `publication_candidates`

| Field | Owner | Redraft policy |
|---|---|---|
| `abstractDraft`, `methodologyRequirements`, `validationRequirements`, `missingWork` | AI-assisted prose, founder-editable | Never overwritten in place. A redraft creates a `publication_revisions` row with old/proposed text; only approval copies proposed → live fields. |
| `readinessScore`, `conflictWarnings` | Computed | Safe to refresh live on the candidate row itself (numbers, not prose) — recorded in the revision's rationale, not gated behind approval, since a number changing isn't a "silent content overwrite". |
| `approvalStatus` | Founder-owned (`publication.approve` is FOUNDER_ONLY_ACTIONS) | Only a founder approving a revision changes this; a proposed revision never changes it. |
| `workingTitle`, `publicationType`, `supportingInventionIds`, `evidenceIds` | Mixed | Structural/citation fields: safe to propose changes in a revision, never silently applied. |

## 5. Missing provenance identified

- Contributions have no `sourceAnalysisVersion`/`sourceRevision` linkage back
  to the change that produced a proposed update — the revision model adds
  this field explicitly so a founder can trace "this proposed text exists
  because of source revision X".
- No AI-assistance disclosure exists on contributions today (publication
  candidates have `aiAssistanceDisclosure`; contributions don't). The
  revision model adds this per-revision so any AI-drafted proposed text is
  labeled.

## 6. Existing duplication to avoid

- Do not create a second "evidence coverage" scorer — reuse
  `evidence_assessments` (already generic over `entityType`) for the
  evidence-coverage dimension of contribution recompute, rather than
  hand-rolling a parallel score on the revision row.
- Do not create a second audit log — reuse `audit_events` (already the
  system-wide append-only log) and follow the `research_decisions` shape
  (previousState/newState/rationale/finalDecisionMaker) for revision
  decisions, since that is the codebase's established founder-gated review
  pattern (see memory: founder-gated-invention-promotion).
