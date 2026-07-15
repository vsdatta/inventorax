---
name: Job-run FK cascade for test cleanup
description: Why a new job_runs table needed onDelete cascade on its projectId FK, and the general lesson for any new child table.
---

Adding a `job_runs` table with a `projectId` FK to `projects.id` (no
`onDelete` clause) broke an existing test that did a raw
`db.delete(projectsTable).where(eq(projectsTable.id, ...))` cleanup, because
every project now gets a job_run created automatically on creation — the
delete hit `job_runs_project_id_projects_id_fk` and failed.

**Why:** once a feature makes a new child row nearly-universal (created on
every parent-creation path, not just occasionally), any pre-existing code —
app code or test cleanup — that directly deletes the parent row without
cascading will start failing FK constraints it never used to hit.

**How to apply:** when adding a table that references an existing entity and
that reference will exist for the vast majority of that entity's rows, default
to `references(() => parentTable.id, { onDelete: "cascade" })` unless there's
a specific reason rows must survive parent deletion (e.g. deliberately
orphaned audit trail). Re-run the *full* existing test suite after adding such
a table, not just new tests for the feature — cascade gaps only surface when
something else tries to delete the parent.
