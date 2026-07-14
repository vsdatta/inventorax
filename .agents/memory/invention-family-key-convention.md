---
name: Invention family key convention
description: How invention "family" grouping keys work in the Invention Family Explorer, needed before writing any code that groups, merges, or reassigns families.
---

The Family Explorer (and any family-mutating endpoint) treats a family's
identity as `invention.familyId ?? invention.id` — a singleton invention
that has never been assigned a family is represented by a "family" whose key
is simply its own id, even though `familyId` is `null` in the database.

**Why:** this lets grouping/display code work uniformly over assigned and
unassigned inventions without inventing a placeholder family row, and it
lets a merge/assign operation turn a singleton into the anchor of a real,
shared family by writing that same id into `familyId` for every member of
the new group.

**How to apply:** any code that merges two family groups must resolve the
resulting shared `familyId` as "the target group's real `familyId` if set,
else the target's own invention id" — and must write that resolved id back
onto the target's own row too if it was previously a singleton (its
`familyId` was `null`). Also respect the existing locked-invention guard
before writing.
