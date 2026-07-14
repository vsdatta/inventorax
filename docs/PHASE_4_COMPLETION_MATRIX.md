# Phase 4 — Code Intelligence Completion Matrix

> **Note:** This document reflects the honest state of each Phase 4 sub-feature
> as of the date it was last updated. Status is never fabricated — BLOCKED and
> NOT STARTED entries are explicit.

---

## Summary

| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 1 | Code-symbol extraction (grounded, citable) | ✅ COMPLETE | Runs in MECHANISM_EXTRACTION phase of every audit/re-evaluate |
| 2 | Architecture-component mapping (grounded, evidence-linked) | ✅ COMPLETE | Groups extracted symbols; evidence links restricted to real symbol IDs |
| 3 | Code intelligence persisted to DB + surfaced in Project Detail | ✅ COMPLETE | `codeSymbolsTable` + `architectureComponentsTable`; GET endpoints; UI in project-detail |
| 4 | Invention family explorer (lineage + cross-family merge signals) | ✅ COMPLETE | `GET /invention-families`; groups by `familyId`; comparison edges; `/invention-families` page |
| 5 | Commercialization-readiness scoring (deterministic, founder-explainable) | ✅ COMPLETE | `POST /inventions/:id/commercialization-readiness/compute`; rule-based (no AI key required); visible in invention-detail |
| 6 | Commercialization paths (previously unused table now with routes + UI) | ✅ COMPLETE | `GET/POST /commercialization-paths`; add/view paths from invention-detail page |
| 7 | Founder review command center | ✅ COMPLETE | `GET /founder-review-queue`; aggregates candidates + conflicts + inventions + contributions + gaps + suggested merges; `/founder-review` page |
| 8 | Phase 4 completion matrix (this document) | ✅ COMPLETE | |
| — | Orgenyx / LIFYNX / AAIU / Aegis specific import logic | 🚫 BLOCKED | No source material provided; intentionally excluded to prevent fabrication |
| — | New external integrations (beyond Google Drive) | 🚫 OUT OF SCOPE | Bounded by task definition |

---

## Detail

### 1 & 2 — Code Symbol Extraction + Architecture Mapping

**Where:** `artifacts/api-server/src/lib/projectAudit.ts`

**How it works:**
- `extractCodeSymbols()`: AI-grounded call (same pattern as `extractCandidatesFromCode`) that returns a citable symbol list `{file, symbolType, name, description, excerpt}`. Every symbol must cite a verbatim excerpt from a real file in the corpus. Returns `[]` (not a fabricated list) when no AI key or no text samples are present.
- `mapArchitectureComponents()`: Groups already-extracted symbols into architecture components (frontend/backend/database/integration/infra/other). Evidence links are validated against the real symbol names extracted in the same run — a component cannot point to a symbol that wasn't actually found.
- `persistCodeIntelligence()`: Inserts to `codeSymbolsTable` and `architectureComponentsTable`, recording all foreign-key-style evidence links by real DB id.

**Runs in:** MECHANISM_EXTRACTION phase of `runProjectAudit` and `runReEvaluate`.

**Degrade behavior:** When AI key is absent or no text samples exist, both functions return empty arrays. The audit continues to completion, architecture summary still produces a file-type histogram, and no fabricated symbols are stored. This is identical to how `extractCandidatesFromCode` behaves.

---

### 3 — Code Intelligence Surfaced in Project Detail

**Routes:**
- `GET /api/projects/:id/code-symbols` — returns `codeSymbolsTable` rows for the project
- `GET /api/projects/:id/architecture-map` — returns `architectureComponentsTable` rows enriched with nested `evidenceSymbols[]` from `codeSymbolsTable`

**Frontend:** `ProjectCodeIntelligenceSection` component (embedded in `project-detail.tsx`) shows architecture component cards grouped by layer (color-coded), each with the evidence symbol chips linking symbol name, type, and file path. Code symbols are listed in a scrollable panel below.

---

### 4 — Invention Family Explorer

**Route:** `GET /api/invention-families`

**Response shape:**
```
{
  families: [{ familyId, members: Invention[], internalComparisons: InventionComparison[] }],
  suggestedMerges: InventionComparison[]  // cross-family, merge-worthy classifications only
}
```

**Logic:**
- Groups inventions by `inventionsTable.familyId` (each invention with no `familyId` becomes a singleton keyed by its own `id` — no family relationship is invented).
- For each family, attaches the pairwise comparisons (already populated via `POST /invention-comparisons/compare`) whose both members belong to the same family — these are the "lineage edges."
- Cross-family comparisons with a merge-worthy classification (EXACT_DUPLICATE, NEAR_DUPLICATE, VARIATION, IMPROVEMENT, SUBCOMPONENT, PARENT_CHILD) are surfaced as `suggestedMerges` — real evidence-backed signals the founder may want to act on; never an automatic family assignment.

**Frontend:** `/invention-families` page with collapsible family cards, singleton grid, and merge-suggestion panel.

---

### 5 — Commercialization-Readiness Scoring

**Design principle:** Deterministic, rule-based, no AI required. Seven measurable signals from the existing registry; each contributes a fixed weight.

| Factor | Weight | Source |
|--------|--------|--------|
| Evidence linked | 20 | `evidenceItemsTable` |
| Inventorship disclosure | 15 | `inventionsTable.inventorshipDisclosure` |
| AI-assistance disclosed | 10 | `inventionsTable.aiAssistanceUsed ≠ "unknown"` |
| Verified/reviewed status | 20 | `inventionsTable.status ∈ [VERIFIED, EVIDENCE_LINKED]` |
| Patent path chosen | 15 | `inventionsTable.patentLabel ≠ "none"` |
| Independently validated | 15 | `validationRecordsTable` |
| No unresolved duplicate signal | 5 | `inventionComparisonsTable` (EXACT/NEAR_DUPLICATE) |

**Routes:**
- `POST /api/inventions/:id/commercialization-readiness/compute` — computes and persists a score row (history preserved; GET returns most recent)
- `GET /api/inventions/:id/commercialization-readiness` — returns latest score

**Frontend:** Readiness card in `invention-detail.tsx` with a progress bar, per-factor checklist (✓/○), rationale text, and "Compute/Recompute" button.

---

### 6 — Commercialization Paths (Previously Unused Table)

**Table:** `commercializationPathsTable` (schema pre-existed, previously had no route or UI)

**Routes:**
- `GET /api/commercialization-paths?inventionId=` — list paths for an invention
- `POST /api/commercialization-paths` — create a path (licensing/product/internal_tool/spinoff)

**Frontend:** Paths card in `invention-detail.tsx` — list + add form with path type selector and description field. Locked inventions disable the add form.

---

### 7 — Founder Review Command Center

**Route:** `GET /api/founder-review-queue`

**Aggregates (live DB reads, nothing synthesized):**
- Pending invention candidates (status = "pending")
- Candidates needing evidence (status = "needs_evidence")
- Open source conflicts (status = "OPEN")
- Inventions requiring human review (status = "REQUIRES_HUMAN_REVIEW")
- Pending research contributions (reviewStatus = "pending_review")
- Open research gaps (founderReviewState = "pending")
- Suggested family merges (cross-family comparison with merge-worthy classification)

Each category returns up to 25 items + a total count. The page links out to the relevant dedicated pages for the actual resolution action (candidate review, conflicts, reconciliation, etc.) — this page aggregates, it doesn't duplicate UI for resolving.

**Frontend:** `/founder-review` page with summary cards (8 totals, color-coded by severity), expandable per-category lists with quick links.

---

## BLOCKED Items — Why No Content

| Entity | Reason |
|--------|--------|
| Orgenyx | No source material, no real data, no file ever provided — insertion of any content would be fabrication |
| LIFYNX | Same |
| AAIU | Same |
| Aegis | Same |

These entries remain BLOCKED in all tracking. Fabricating content for them would directly violate the core grounded-intelligence principle of this system. When (and only when) real source archives are uploaded and processed by the audit pipeline, the normal extraction/candidate flow will generate evidence-backed records. Nothing is pre-populated.

---

## Tests Written

`artifacts/api-server/tests/phase4Intelligence.test.ts` covers:
- Commercialization scoring: zero score for undisclosed invention; correct factor accumulation; duplicate-signal penalty
- `GET /api/inventions/:id/commercialization-readiness` — 404 before compute
- `POST /api/inventions/:id/commercialization-readiness/compute` — computes, persists, most-recent via GET
- `GET /api/projects/:id/code-symbols` — DB isolation by projectId
- `GET /api/projects/:id/architecture-map` — enriched component with evidenceSymbols embedded
- `GET /api/invention-families` — grouping by familyId; singleton family; cross-family suggestedMerge
- `GET /api/founder-review-queue` — aggregates candidates and conflicts
- `GET/POST /api/commercialization-paths` — list and create
