---
name: Fake fixture sources fail fast in background pipelines
description: DB-only source fixtures with fake object_path make resumed/retried pipeline runs fail within seconds via ObjectNotFoundError — expected, not a bug.
---

When a test (unit or e2e) seeds a `sources`/`projects`/`job_runs` row directly
via SQL/DB inserts (no real ZIP uploaded to object storage) and then exercises
an action that re-invokes the real background pipeline — Resume, Retry Failed
Stage, or any other `runProjectAudit`/`runReEvaluate` re-entry point — the
pipeline actually runs for real. Within a couple of seconds it hits
`ObjectStorageService.getObjectEntityFile` for the fixture's fake
`object_path` and throws `ObjectNotFoundError`, driving the job_run/project to
`FAILED`.

**Why:** these pipeline entry points are not mocked or stubbed in this
codebase — every DB fixture that looks like a real source/project is
indistinguishable from a real one to the pipeline, so it tries to actually do
the work.

**How to apply:** when writing tests or e2e plans that exercise resume/retry/
cancel via DB-seeded fixtures, don't assert on the fixture's terminal pipeline
status (QUEUED/RUNNING briefly, then FAILED with ObjectNotFoundError is
*expected*). Assert on the things that are actually under test instead: the
new job_run row's existence, its lineage pointer
(`resumedFromJobRunId`/`retryOfJobRunId`), its label, and that the original
row is preserved unmutated. If a test genuinely needs the pipeline to
succeed end-to-end, upload a real minimal ZIP via the actual upload flow
first rather than hand-inserting a fake `object_path`.
