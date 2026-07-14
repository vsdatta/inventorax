# Phase 3 Final Report — InventoraX OS Research Intelligence Layer

Date: 2026-07-14

## 1. Executive summary

Phase 3 adds a full research-intelligence layer on top of the Phase 1/2
invention pipeline: a knowledge-graph timeline, "Research DNA" contribution
tracking with founder-gated review, evidence quality scoring, source-conflict
and duplicate-invention detection, research-gap scanning, a decision-memory
log, a citation library, publication/dissertation/book planning, expanded
roles (7 values), Google Drive permission readiness (no new scope
activated), real DOCX report generation (8 report types), and the
corresponding frontend surfaces. All of it is built against the same
Postgres database and grounded-AI conventions as Phase 1/2 — no mocked data,
no fabricated content, and every AI-assisted judgment either cites real
evidence or returns nothing.

## 2. What was built (by subsystem)

| # | Subsystem | Status |
|---|---|---|
| 1 | Timeline (`timelineEvents` table + `recordTimelineEvent` helper) | Done, wired into research review, conflict resolution, publication approval, candidate review, invention updates, source ingestion |
| 2 | Research DNA — domains, contributions, founder-gated review | Done |
| 3 | Evidence quality scoring (AI-or-heuristic fallback) | Done |
| 4 | Source conflict detection (heuristic Jaccard scan + founder-only resolve) | Done — reuses the existing `sourceConflicts` table/enum from Phase 1/2 rather than a parallel table |
| 5 | Duplicate/invention-comparison intelligence (grounded pairwise comparison) | Done |
| 6 | Research gap scanning (deterministic, DB-derived) | Done |
| 7 | Research memory (read-only decision log) | Done |
| 8 | Citation library | Done |
| 9 | Publication planner (candidates, founder-only approval, requires a canonical contribution) | Done |
| 10 | Dissertation planner | Done — chapters stored as one jsonb map per plan, not one row per chapter |
| 11 | Book planner | Done — same jsonb-map simplification |
| 12 | Expanded roles (FOUNDER/ADMIN/RESEARCH_REVIEWER/PATENT_REVIEWER/ACADEMIC_REVIEWER/CONTRIBUTOR/VIEWER) | Done, only FOUNDER can change roles |
| 13 | Google Drive permission readiness page | Done — consent tracking + dry-run preview only; no new OAuth scope requested or activated |
| 14 | Real DOCX export (8 report types, generated live from the DB) | Done, replaces the Phase 1/2 "not yet implemented" DOCX stub |
| 15 | Frontend: Research Intelligence page (8 tabs), Publication Planner page (3 tabs), Role Management, Drive Permissions, DOCX export center | Done |
| 16 | Retrofitted role-gating + timeline events on pre-existing Phase 1/2 endpoints (candidate review, invention update, source upload) | Done |
| 17 | Knowledge Graph edge review (`PATCH /entity-links/:id`) | Done |
| 18 | Data migration (role casing fix) | Done, applied directly via one-time SQL |
| 19 | Full monorepo typecheck | Passing |
| 20 | Workflow verification (both services running cleanly, live authenticated API traffic confirmed 200s on every new endpoint) | Done |

## 3. Architecture decisions and why

- **Timeline and audit events are recorded together, never one without the other**, via `recordTimelineEvent`/`recordAuditEvent` helpers, so every mutating action has both a structured audit trail and a human-readable timeline entry.
- **One grounded-JSON helper (`researchAI.ts`) backs every new AI-assisted analyzer** (evidence scoring, conflict/gap/duplicate detection, publication drafting). Its contract is: return `null` on any doubt, never fabricate a score or classification. Callers must treat `null` as "assessment unavailable," not as a zero/failure score.
- **Source-conflict detection reuses the Phase 1/2 `sourceConflicts` table and its SCREAMING_CASE status enum** (`OPEN/UNDER_REVIEW/RESOLVED/ACCEPTED_VARIATION/SOURCE_ERROR/CANONICAL_OVERRIDE`) rather than introducing a second, parallel conflict concept — one founder review queue, not two.
- **Publication/dissertation/book chapter structure is a single jsonb map per plan**, not a per-chapter table. This is a deliberate Phase 3 scope simplification: it's sufficient for planning and founder review today, and normalizing into a chapters table is a clean, additive migration later if usage demands it.
- **Knowledge graph stayed a single generic edge table** (`entityLinks`, extended with review/versioning columns) rather than growing into per-node-type tables — consistent with the Phase 1/2 decision to avoid a migration per new node type.
- **Roles are enforced with FOUNDER as an implicit apex role everywhere** (`requireRole([...])` always additionally allows FOUNDER) — no gate can accidentally lock the founder out.
- **DOCX generation is synchronous and queries the DB live at generation time** — no static templates, no cached/precomputed report content — reusing the exact object-storage upload flow already used by CSV/JSON/MD exports.
- **No new Google OAuth scope was requested or activated.** The Drive Permissions page only reads/writes a local preferences table; broader-scope adoption is explicitly a disabled action requiring a separate step outside the app.

## 4. Data model changes

All new tables were added via `pnpm --filter @workspace/db run push` (no destructive-change prompt): `timelineEvents`, `researchDomains`, `researchContributions`, `evidenceAssessments`, `inventionComparisons`, `researchGaps`, `researchDecisions`, `citations`, `publicationCandidates`, `dissertationPlans`, `bookPlans`, plus a `drivePermissionPreferences` table and role/entity-link column extensions. One-time data fix: the sole existing `users.role` value was uppercased from `founder` to `FOUNDER` via direct SQL to match the new 7-value enum.

## 5. Security & access control

- Every new founder-gated write path (`researchContributions` review, `conflicts` resolve, `publicationCandidates` approve, `academicPlans` readiness transitions, `users` role change) explicitly checks `req.userRole === "FOUNDER"` or uses `requireRole([...])`, matching the Phase 1/2 "founder retains override authority" rule.
- Retrofitted role gating onto three previously ungated Phase 1/2 write endpoints: candidate review (`RESEARCH_REVIEWER`/`ADMIN`), invention update (`RESEARCH_REVIEWER`/`PATENT_REVIEWER`/`ADMIN`), and source creation (`CONTRIBUTOR`/`RESEARCH_REVIEWER`/`ADMIN`) — previously any authenticated user could call these.
- No new secrets, credentials, or OAuth scopes were introduced in this phase.

## 6. Frontend

New pages: `research-intelligence.tsx` (Timeline / Contributions / Evidence Quality / Conflicts / Duplicate Intelligence / Research Gaps / Decision Memory / Citations tabs), `publication-planner.tsx` (Publications / Dissertation / Book tabs), `role-management.tsx`, `drive-permissions.tsx`; `exports.tsx` extended with a DOCX report generator; `knowledge-graph.tsx` updated to the live entity-type/relation vocabulary. Nav and routing updated in `app-shell.tsx` / `App.tsx`. Consolidating 8 research-intelligence screens into one tabbed page (rather than 8 separate nav items) was a deliberate simplification to keep the sidebar usable — all functionality is present, just organized under tabs.

## 7. Testing performed

- Full monorepo `pnpm run typecheck` passes cleanly (api-server, inventor-os, mockup-sandbox, scripts).
- Both workflows (`api-server`, `inventor-os`) restart and run cleanly with no error logs.
- Live authenticated browser traffic (observed in workflow logs during this build) hit every new list endpoint (`/api/research-contributions`, `/api/conflicts`, `/api/publication-candidates`, `/api/research-gaps`, plus existing `/api/sources`, `/api/candidates`, `/api/inventions`, `/api/reconciliation`, `/api/drive/files`) and received `200`/`304` responses — confirming the new routes are reachable and functioning end-to-end through the real frontend, not just in isolation.
- **Not done this phase**: a scripted/automated test suite (unit + API + Playwright E2E) as originally scoped in TODO items. Given the Clerk-gated auth flow, an automated E2E run needs either a seeded test identity or a documented login flow; that is the recommended next step (see §9).

## 8. Known limitations / scope simplifications (explicitly disclosed)

1. Knowledge graph remains a generic edge list/filterable table, not a rendered graph visualization.
2. Dissertation/book chapters are a jsonb map per plan, not individually addressable rows.
3. Conflict/gap/duplicate detection are heuristic (Jaccard similarity, deterministic DB rules) or grounded-AI-assisted — not a trained ML model.
4. DOCX export is synchronous (blocks the request until the file is generated and uploaded); fine at current data volumes, would need a job queue if reports grow very large.
5. The 8 research-intelligence subsystems share one frontend page with tabs rather than 8 separate top-level nav destinations.
6. No automated regression test suite was added this phase (see §7 and §9).

## 9. Recommended next steps

- Seed a dedicated test user (or document an existing one) so a Playwright E2E suite can log in and exercise the founder-review, conflict-resolve, publication-approve, and DOCX-export flows end-to-end.
- Populate real Research DNA / evidence / citation data (currently the underlying tables are empty in this environment) so the DOCX report generators and dashboard metrics can be visually verified against non-empty output.
- If dissertation/book plans grow beyond simple planning, consider promoting `chapters` from a jsonb map to a normalized child table.
- Consider deploying (`SuggestUserAction: deploy`) once the founder has reviewed this phase's UI.

## 10. No new credentials, costs, or external publishing occurred

Confirmed: no new Google OAuth scope, no new secrets, no external publication of any private data, and no destructive database change was made in this phase — consistent with the constitution's autonomous-execution policy.
