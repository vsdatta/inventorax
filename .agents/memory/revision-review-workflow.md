---
name: Revision review workflow pattern
description: How to safely auto-recompute derived fields on founder-authored entities without ever silently overwriting their prose/content edits.
---

## The pattern

When an automated recompute step could touch a founder-authored entity
(research contribution, publication candidate, or similar), split the
write into two tiers:

- **Routine/numeric/derived fields** (scores, readiness, recommended next
  actions) — safe to apply directly to the live row.
- **Substantive fields** (prose, contradictions, weakened evidence,
  changed linkage/support) — never write directly. Create a revision row
  instead: full `previousVersion`/`proposedVersion` snapshots (not a diff),
  `changedFields`/`unchangedFields`, a rationale, optional AI disclosure,
  and a review status. A human must approve before the live row changes.

**Why:** an automated sweep that "fixes" a contribution or candidate after
some unrelated evidence change is exactly the kind of silent overwrite that
erodes trust in a founder-facing system of record — the founder's own
edits must never be clobbered without visibility and consent.

**How to apply:** store full snapshots, not diffs, so `restore` never has
to re-derive state — it just copies the revision's own recorded
`previousVersion` back. Share one approve/reject/restore implementation
across entity types rather than duplicating per-entity logic.

## Ticket resolution vs. founder approval

An invalidation ticket should resolve once the recompute/redraft step has
*run and produced its output* (applied a routine field, or created a
revision) — not once a founder later approves that revision. Otherwise a
single open revision blocks the ticket queue forever and breaks the
existing "resolve exactly the open tickets" sweep contract.

**Why:** ticket-open means "this hasn't been looked at yet," not "nothing
here has changed." Once a revision exists, the review workflow (not the
invalidation engine) owns what happens next.

## Attributing a project to a global entity's activity

If a related entity (contribution, publication candidate) has no
`projectId` column because it's genuinely a global/cross-project entity,
don't add one just to scope a summary count. Instead, trace back through
whatever *did* trigger the activity and is itself project-scoped — e.g. an
invalidation ticket's `invalidationRecordId` — and count via that join.

**Why:** inventing a foreign key on a genuinely global entity to serve one
UI rollup creates a schema lie; the entity isn't actually project-scoped.
