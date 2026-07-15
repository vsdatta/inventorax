---
name: Global feed over parallel tables/notifications
description: Pattern for aggregating two structurally-similar-but-separate entity tables into one global feed without a parallel schema or notifications table.
---

When asked for a global "inbox"/feed that spans two (or more) existing, structurally
similar tables (e.g. contribution revisions + publication revisions), do not create a new
unified table or a separate notifications table. Instead:

- Write one aggregation module that reads both tables, normalizes rows into a shared
  in-memory item shape (tag each with its `kind`), and exposes filter/summarize functions
  over that normalized list.
- Compute urgency/priority deterministically from real fields already on the rows (status,
  age, keyword checks on existing text fields) — never introduce a new AI-scored field for
  something that must be explainable and testable.
- For "notification" behavior, add a summary/count endpoint the frontend polls (e.g. every
  60s) and expose the same numbers as a nav badge. This is a live read, not a persisted,
  dismissible notification — if a future ask needs seen/unseen state, that's a new,
  explicit small table, not a retrofit of this pattern.
- For bulk actions across the two kinds, dispatch bulk operations to the *existing*
  single-item action functions per row (don't reimplement approve/reject logic). A
  mixed-kind batch should report per-item success/failure so different authorization rules
  per kind don't force an all-or-nothing batch.
- Any new column needed for the feed (e.g. an assignable-reviewer field) should be added
  identically to both underlying tables rather than moved into a new join table.

**Why:** keeps the feature purely additive/reversible, keeps authorization identical to
the existing single-item routes (no new authz surface to get wrong), and avoids a second
source of truth for revision state.
