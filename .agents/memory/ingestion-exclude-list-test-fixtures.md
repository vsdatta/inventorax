---
name: Ingestion exclude-list vs content-skip in tests
description: Why node_modules-style test fixtures can no longer be used as a "cheap to process" stand-in, and the envInt() override gotcha that bit fixing it.
---

The default ingestion exclude-list (`DEFAULT_EXCLUDE_CATEGORIES` in
`artifacts/api-server/src/lib/ingestionConfig.ts`) drops matching paths
(node_modules, vendor, dist/build, coverage, caches, .git, lockfiles) from
the inventory entirely before Phase 1 even records them — they are no
longer just "skip"-classified-but-counted the way they used to be.

**Why this matters for tests:** older large-fixture tests used
`node_modules/...` paths purely as a trick to get "skip" classification
(no real per-entry content fetch) so thousands of synthetic entries stayed
fast. That trick is gone now — those paths are excluded outright, so
`fileCount`/inventory assertions against them will read 0, and if you
rename them to a non-excluded path they fall back to the *real* content
fetch, which is too slow at 20k+ entries (each fetch is 2 ranged
`file.download()` calls).

**How to apply:** to keep large synthetic fixtures cheap without touching
the exclude-list, put them on the *size-based* content-skip path instead:
override `INGEST_MAX_SINGLE_FILE_BYTES` low before dynamically importing
`projectAudit` (env is read once at module load via `envInt()`), and make
fixture file content exceed that threshold.

**Gotcha:** `envInt()` in `ingestionConfig.ts` falls back to the default
for any non-positive parsed value (`parsed > 0` check) — setting the env
var to `"0"` silently does nothing (default 50MB stays in effect and
1-byte fixtures don't get skipped). Use a small *positive* value (e.g.
`"1"`) and give fixtures content over 1 byte.
