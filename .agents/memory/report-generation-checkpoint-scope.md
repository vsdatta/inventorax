---
name: REPORT_GENERATION checkpoint is the DOCX export route, not a pipeline phase
description: The REPORT_GENERATION checkpoint surface is routes/docxExports.ts (generateDocxReport), not a step inside runProjectAudit's phase loop. projectId is nullable for portfolio-wide exports.
---

## Rule
When checkpointing REPORT_GENERATION, the correct call site is the on-demand DOCX export endpoint (`POST /api/docx-exports/:projectId` → `generateDocxReport` in `routes/docxExports.ts`), not a phase step inside `runProjectAudit`.

The checkpoint identity uses `projectId = null` for portfolio-scoped (multi-project) reports. The `job_checkpoints.projectId` column is nullable precisely for this reason. Lookup uses `isNull(jobCheckpointsTable.projectId)` when identity carries `null`.

## Why
There is no `REPORT_GENERATION` step in `runProjectAudit`'s phase loop — report generation is separate and on-demand. The input hash for DOCX export includes a live `getDocxReportCounts()` snapshot so a stale cached report is never silently reused when underlying invention/evidence/candidate data has changed since the report was generated.

## How to apply
- When adding new checkpoint phases to the pipeline, check whether the work happens inside `runProjectAudit` or as a separate on-demand route. Only pipeline-loop phases get a `phase` string in the `JOB_RUN_PHASES` array; on-demand routes get checkpointed inside their own route handler.
- Any checkpoint with `projectId = null` requires `isNull(...)` in the Drizzle `where` condition, not `eq(..., null)`, which is falsy in SQL.
- The `job_checkpoints.jobRunId` can be null too (e.g., portfolio-wide reports with no single owning run). Both FKs are nullable for this reason.
