# Release 1.0 — Dependency Map

Arrows mean "depends on" (must land first). Milestones without an arrow have no hard prerequisite and can start immediately / in parallel.

```
Milestone A (prod redeploy + security verification)
    — no dependencies, start immediately

Milestone F1 (corpus portfolio baseline schema)
    — no dependencies, start immediately (parallel with A)
    └─→ F2 (bulk registry import)
            └─→ F3 (reconciliation dashboard)
                    └─→ Milestone G (item-level population, per portfolio, BLOCKED on source docs)

Milestone B1 (expand source status enum)
    └─→ B2 (Analyze Changes Only action)
    └─→ C1 (batch/resumable ZIP pipeline) — benefits from B1's richer status but not hard-blocked

Milestone C2 (default exclude-list)      — no dependencies
Milestone C3 (ephemeral deletion receipts) — no dependencies

Milestone D1 (architecture export/viz)   — no dependencies
Milestone D2 (expand code-symbol taxonomy) — no dependencies

Milestone E1 (reconcile label enums)     — no dependencies
Milestone E2 (bulk review actions)       — no dependencies

Milestone H1 (Playwright scaffold)       — no dependencies
    └─→ H2 (core E2E happy path)
            └─→ H3 (extended E2E coverage) — also benefits from F1–F3 existing so reconciliation steps are testable

Milestone I1 (final release report)
    ← depends on whichever subset of A–H the founder agrees constitutes "done enough" for Release 1.0;
      does not require literally every item above to be complete.
```

## Cross-cutting constraints that apply regardless of order

- **Founder-gated invention mutation rule** (see memory `founder-gated-invention-promotion.md`): any new import or bulk-review path (F2, E2) must route through the existing single review-mutation endpoint, never add a second way to create/mutate an `inventions` row.
- **No fabrication rule**: F2 (bulk import) and D2 (symbol taxonomy expansion) must degrade to "insufficient evidence" / empty rather than inventing item-level data when a source document doesn't actually contain it — this is the same contract already used throughout the Phase 4 extraction code.
- **Concurrent task-agent awareness**: task #16 (readiness staleness) is currently merging, with #19/#20 freshly proposed from that work. Milestone E/D work should avoid touching `commercialization.ts` or the invention-detail readiness card until that lands, to avoid merge conflicts.
- **Test-auth gotcha** (memory `test-auth-seeded-user-ids.md`): any new tests (B, C, D, E, F, H) must use real seeded `TestUserId`s (`test_founder`, `test_admin`, etc.), never invented persona names.
