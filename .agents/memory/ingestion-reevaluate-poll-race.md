---
name: Ingestion poll-loop terminal-status fix
description: The ingestion test poll loop must check for all terminal statuses, not just != "running", or it exits early on "queued".
---

## Rule
The poll helper in `tests/ingestion.test.ts` must continue looping while the project status is NOT in `TERMINAL_STATUSES = { "completed", "completed_with_warnings", "failed" }`.

## Why
A plain `status !== "running"` condition exits immediately if the project is still `"queued"` (not yet picked up by the pipeline). This caused the test to see `"queued"` after the POST, treat it as done, and assert on a still-in-progress run — producing a false failure or stale state assertion. The root cause was that the test was written before `"queued"` was a visible intermediate state; once the job run lifecycle was made explicit, `"queued"` became a real durable status the poll loop must wait through.

## How to apply
Any test or script polling project/job status must loop while not in the terminal set, never while equal to a single running state. Pattern:
```ts
const TERMINAL = new Set(["completed", "completed_with_warnings", "failed"]);
while (!TERMINAL.has(status)) { /* sleep + refetch */ }
```
Applied and confirmed stable in `tests/ingestion.test.ts`.
