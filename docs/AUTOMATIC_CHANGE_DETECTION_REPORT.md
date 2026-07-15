# Automatic Change Detection — Status Report

_Written 2026-07-15, following the "continuous source change detection + automatic incremental
re-analysis" directive._

## Audit: what already existed

Before this session, InventoraX OS already had a real foundation for change-aware auditing:

- **Content hashing** — every source has a `sha256` (`sources.sha256`); every project run records
  `sourceHashAtAnalysis`, and every ZIP file entry carries its CRC-32 from the archive's central
  directory (`FileInventoryEntry.crc32` in `projectAudit.ts`).
- **Version lineage** — projects form an immutable chain (`rootProjectId` / `previousVersionId` /
  `versionNumber`); a version's `retainedIntelligence.inventory` preserves the full per-file
  inventory (path, size, crc32, sha256) so a later run can diff against it without re-fetching the
  archive.
- **A real "Analyze Changes Only" mode** (`analysisMode === "changes_only"`) — it diffs the current
  ZIP's per-file CRC-32/size against the previous version's retained inventory, marks each file
  `unchanged` or not, and reuses unchanged files' prior extracted text/hash instead of
  re-processing them. `routes/projects.ts` already refuses to start this mode if the source hash
  hasn't drifted at all.
- **A post-audit cascade** (built earlier this session, task #67) — every completed audit
  automatically sweeps all stale commercialization-readiness scores
  (`sweepStaleReadinessScores` → `runPostAuditCascade` in `projectAudit.ts`), and approving a
  research contribution automatically drafts a publication candidate
  (`publicationCandidates.ts`). Confirmed still intact and passing.

What did **not** exist: a durable, queryable record of *what specifically* changed (which files
were added/modified/removed/renamed) that a founder could inspect after the fact, independent of
re-deriving it from raw ZIP bytes.

## Built this session: the change set

Reused the existing generic, immutable `audit_events` table (`entityType`/`entityId`/`action`/
`metadata`, already exposed at `GET /api/audit-events`) instead of adding a parallel table —
consistent with how every other immutable trail in this app is modeled.

- `recordSourceChangeEvent()` (`artifacts/api-server/src/lib/projectAudit.ts`) runs once per
  Analyze-Changes-Only audit, right after the ZIP inventory diff and before any downstream
  extraction. It classifies every file into exactly one of:
  - **Added** — new path, no prior counterpart.
  - **Modified** — existing path whose content hash changed.
  - **Removed** — a prior path missing from the new inventory.
  - **Renamed** — a path that disappeared and a path that appeared, paired by identical
    `crc32`+size (so a straight move is never miscounted as a remove+add).
  - Also carries `previousSourceHash`, `currentSourceHash`, and `revisionId` (the GitHub commit
    SHA, when the source's origin metadata has one).
- The event is written as one immutable `audit_events` row (`action: "source_change_detected"`,
  `entityType: "project"`), with an idempotency check by `(entityType, entityId, action)` so a
  crashed-and-resumed or manually retried audit run never records a duplicate — verified by a
  dedicated test.
- **Founder-facing "View Change Set"** — the project detail page now has a "View change set" link
  next to the existing Analyze-Changes-Only summary, opening a dialog that lists added/modified/
  removed/renamed files by querying the existing audit-events endpoint (no new API surface).

### Tests added
`artifacts/api-server/tests/sourceChangeEvents.test.ts` — three real end-to-end runs through
`runProjectAudit`:
1. One run covering all four change types at once (added, modified, removed, renamed).
2. A byte-identical re-sync producing an explicit, present-but-empty change set.
3. The same project audited twice in a row (simulating a retry) producing exactly one event, not
   two.

All pass, alongside the pre-existing `analyzeChangesOnly.test.ts`, `postAuditReadinessCascade.test.ts`,
and `sourceLifecycle.test.ts` (no regressions). Both workflows (`api-server`, `inventor-os`)
typecheck clean and restart cleanly.

## Explicitly deferred (not built this session)

The full directive describes an 11-point system (new stored status enum, per-stage incremental
re-analysis of architecture/mechanism/candidate-comparison, a `FULL_REBUILD_RECOMMENDED` state,
`Revert Derived Analysis` / `Ignore Change` / `Mark Source Canonical` actions, and a browser
E2E suite for the whole changed-source workflow). Building all of it in one pass would mean a deep,
high-risk rewrite of the core audit pipeline without founder sign-off on the design. Deferred,
each as its own right-sized follow-up:

- **True per-stage incremental re-analysis.** Today "Analyze Changes Only" skips re-hashing/
  re-extracting unchanged *files*, but Mechanism Extraction and Invention Comparison still run
  against the whole project state, not just files/candidates affected by the diff. Narrowing that
  is a real pipeline redesign, not a small patch.
- **New stored status values** (`UP_TO_DATE`, `CHANGES_DETECTED`, `CHANGE_ANALYSIS_QUEUED/
  RUNNING/COMPLETE/FAILED`, `FULL_REBUILD_RECOMMENDED`). The existing `SOURCE_STATUSES` enum
  deliberately keeps "changed since last audit" as a *derived overlay*, not a stored status,
  specifically so it can co-occur with any pipeline phase — folding in new terminal states needs
  its own design pass, not a drive-by enum edit.
- **Ignore Change / Mark Source Canonical / Revert Derived Analysis** actions — each changes
  founder-facing semantics (what counts as "reviewed", what a re-audit is allowed to touch) and
  deserves its own scoping rather than being bolted onto this change.
- **Full browser E2E for the changed-source workflow** — the existing Playwright scaffold
  (`release1-h1`) is the right place for this; added here without that harness would just be a
  bespoke one-off.

## Founder authority preserved

No canonical corpus count, invention approval, or publication approval is touched automatically by
this work — the new change-set record is purely informational (detection + visibility), and the
existing cascades it complements were already scoped (task #67) to never auto-approve or
auto-merge.
