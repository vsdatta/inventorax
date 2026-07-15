---
name: Scoping sprawling autonomous directives
description: Pattern for handling mega-prompts that list many (10+) requirements at once.
---

Autonomous "NEXT EXECUTION TASK" style directives in this project sometimes list an entire
system's worth of requirements at once (new schema fields, new states, per-stage pipeline
rewrites, new UI actions, a full E2E suite, a docs report) with instructions like "do not stop
after typecheck" / "proceed automatically."

Treat these the same way as any other large ask: audit what already exists first (dispatch an
explore subagent against the specific claims in the directive — schema fields, enum values,
existing actions/tests), then ship the single highest-value, safely-scoped slice this session,
and write a completion report that explicitly lists what was built vs. explicitly deferred with a
one-line reason for each deferral.

**Why:** Attempting all 10+ requirements in one pass on a shared production pipeline (e.g. the
core audit pipeline) risks a large, hard-to-review, high-blast-radius change with no founder
sign-off on design tradeoffs (e.g. new stored status enum values, revert/ignore actions that change
review semantics). A resulting audit is often already 60-80% real infrastructure the directive's
author didn't know existed — surfacing that first prevents rebuilding it.

**How to apply:** For any directive with many numbered requirements and a "create docs/REPORT.md"
instruction, treat the report as the deliverable that reconciles "what the prompt asked for" against
"what's now true," not as a checklist to silently satisfy 1:1. Explicit deferral with reasoning is
the correct outcome for large/risky items, not a failure to complete the task.
