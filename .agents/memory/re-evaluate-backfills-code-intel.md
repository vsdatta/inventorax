---
name: Re-Evaluate backfills code intelligence
description: The existing Re-Evaluate action already runs Phase-4 code symbol/architecture extraction, even for projects that never had it.
---

`runReEvaluate` (in `artifacts/api-server/src/lib/projectAudit.ts`) unconditionally calls
`extractCodeSymbols` / `mapArchitectureComponents` / `persistCodeIntelligence` using the
target project's retained intelligence — it does not check whether code symbols already
exist. Retained intelligence itself is always saved on every completed audit, regardless of
when Phase 4 shipped.

**Why:** Older projects audited before Phase 4 existed have `retainedIntelligence` but zero
`code_symbols` rows. No new backend workflow was needed to backfill them — the existing
Re-Evaluate endpoint (`POST /projects/:id/reevaluate`) already does it.

**How to apply:** When surfacing "needs re-scan" / "missing code intelligence" signals for
old projects, point the fix at the existing Re-Evaluate action rather than building a new
extraction pathway. Detect staleness via `codeSymbolCount` (count of `code_symbols` rows for
the project), not a stored flag — it must reflect the live DB state.
