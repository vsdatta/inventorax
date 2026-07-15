// Standalone entry point for the one-time historical job_run backfill.
// Safe to run multiple times (see backfillJobRuns() doc comment) and safe
// to run in any environment — it never touches a project that already
// has a job_run.
import { backfillJobRuns } from "../src/lib/jobRunBackfill";

const result = await backfillJobRuns();
console.log(`Backfill complete: created ${result.created} job_run row(s), ${result.skipped} project(s) already had one.`);
process.exit(0);
