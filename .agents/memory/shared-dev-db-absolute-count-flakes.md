---
name: Absolute-count test assertions rot in a shared dev DB
description: Tests asserting exact/absolute row counts across session-shared Postgres tables flake as fixtures accumulate over many sessions; verify via git diff before assuming a regression.
---

`commercializationBulkRecompute.test.ts` (asserts `checkedCount` equals a
freshly-queried count of all scored inventions) and `impactGraph.test.ts`
(asserts `edgesAlreadyPresent` equals an exact small number) both fail
intermittently — even run alone — because the shared dev Postgres accumulates
fixture rows (scored inventions, code symbols with matching names across many
past test projects) across every session that has ever run the backend test
suite. Neither failure relates to unrelated feature work merged in the same
session.

**Why:** per the existing "Test DB shares real users" lesson, the whole test
suite runs against the one real dev database, not a per-run ephemeral one —
so any assertion that isn't scoped to fixtures created *within that test* is
implicitly an assertion about the entire database's history.

**How to apply:** before treating a failing test as a regression you caused,
check `git status`/`git diff` on the failing test file and the code it
exercises — if neither changed, and the assertion is count-based across a
table other tests/sessions also write to, suspect DB-growth flakiness first.
Reproduce in isolation (single file, no other tests running) to confirm it's
not a parallel-worker race either. Don't attempt to "fix" these by chasing the
count; the durable fix (out of scope for most tasks) is to make the
assertions relative to fixtures the test itself created.
