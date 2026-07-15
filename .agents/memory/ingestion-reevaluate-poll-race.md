---
name: Pre-existing flaky Re-Evaluate polling test
description: ingestion.test.ts's Re-Evaluate poll loop breaks on the initial "queued" status, not just "completed"/"failed" — a race unrelated to job logic changes.
---

`tests/ingestion.test.ts` → "Re-Evaluate succeeds using retained intelligence after the
raw archive has been deleted" polls for completion with:

```
if (reevaluated.status !== "running") break;
```

The fire-and-forget audit job starts life at `status: "queued"` and only flips to
`"running"` once its async function actually executes. If the test's first poll fires
before that happens, `"queued" !== "running"` is true and the loop exits immediately,
failing the subsequent `expect(status).toBe("completed")`.

**Why:** This is a genuine race in the test's break condition, not a job-status-writing
bug — confirmed by reading the status-write code (running → ... → completed always
happens in order) and by reproducing intermittent failure (2 of 3 isolated runs failed,
1 passed) with no code changes between runs.

**How to apply:** Don't chase this by touching job status-write ordering. The real fix
is changing the loop to break only on a terminal status (`completed`,
`completed_with_warnings`, `failed`), never on "not currently running".
