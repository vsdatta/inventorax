# VND Inventor Intelligence OS ("InventraX")

The permanent research, invention-discovery, evidence-management, and
forensic-audit platform for Vikas Datta's (VND TECH LLC) full body of
inventive work — 340+ declared inventions, books, patents, source code, and
project archives. It ingests raw source material, uses grounded AI to propose
invention candidates, and only ever promotes a candidate to a registered
invention through an explicit founder review decision, with an immutable
audit trail behind every action.

Governed by `docs/CONSTITUTION.md` (the InventraX Master Execution
Constitution v2.0, supplied by the user) — read it before making any
architectural decision on this project. It supersedes prior scope docs unless
a higher-priority rule says otherwise, and its execution policy is: proceed
autonomously on any reversible, no-new-credential, no-cost, non-legal-ownership
action; only stop for irreversible/costly/external-publishing/ownership
changes or things that need real human authorization.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server
- `pnpm --filter @workspace/inventor-os run dev` — run the web app
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` (Postgres), `CLERK_SECRET_KEY` / `CLERK_PUBLISHABLE_KEY` / `VITE_CLERK_PUBLISHABLE_KEY` (auth), `DEFAULT_OBJECT_STORAGE_BUCKET_ID` / `PRIVATE_OBJECT_DIR` / `PUBLIC_OBJECT_SEARCH_PATHS` (object storage), `AI_INTEGRATIONS_OPENAI_API_KEY` / `AI_INTEGRATIONS_OPENAI_BASE_URL` (grounded AI extraction)

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5, auth via Clerk (`@clerk/express`), JIT-provisioned local `users` row per Clerk identity
- DB: PostgreSQL + Drizzle ORM (users, sources, extractionJobs, projects, inventions, inventionCandidates, evidence, reviewDecisions, auditEvents, exports, entityLinks — the generic knowledge-graph edge table)
- Frontend: React + Vite, wouter routing, TanStack Query, shadcn/ui, Tailwind v4, `@clerk/react`
- API contracts: OpenAPI spec (`lib/api-spec/openapi.yaml`) → Orval-generated Zod schemas + React Query hooks (`lib/api-client-react`)
- File parsing: `pdf-parse` (v2, class-based `PDFParse` API — not a default function), `mammoth` (docx), `adm-zip` (project audits), `yaml`
- AI: OpenAI via Replit AI Integrations proxy (no embeddings endpoint available — see Architecture decisions)
- Object storage: uploaded sources and generated exports both live in App Storage, accessed via presigned URLs

## Where things live

- `lib/api-spec/openapi.yaml` — source of truth for the entire API contract; edit here, then run codegen
- `artifacts/api-server/src/routes/` — one file per resource (sources, projects, candidates, inventions, evidence, reconciliation, auditEvents, exports)
- `artifacts/api-server/src/lib/extraction.ts` — resumable extraction job worker (file parsing → chunking → grounded candidate proposal)
- `artifacts/api-server/src/lib/projectAudit.ts` — ZIP forensic audit pipeline (security scan + architecture summary + candidate extraction from code)
- `artifacts/api-server/src/lib/exportGenerators.ts` — real CSV/JSON/MD export generation
- `lib/db/src/schema/` — Drizzle schema (source of truth for the data model)
- `artifacts/inventor-os/src/pages/` — one file per screen (dashboard, source-vault, project-audits/-detail, candidate-review, invention-registry/-detail, knowledge-graph, research-intelligence, publication-planner, reconciliation, audit-log, exports, roles, drive-permissions)
- `artifacts/api-server/src/lib/docxGenerators.ts` — real DOCX report generation (8 report types) from live DB queries
- `artifacts/api-server/src/lib/researchAI.ts` — shared grounded-JSON-completion helper for AI-assisted analyzers (evidence scoring, conflict/duplicate/gap detection, publication drafting); returns `null` on any doubt rather than fabricating
- `artifacts/api-server/src/lib/timeline.ts` — shared helper for recording timeline events consistently alongside audit events

## Architecture decisions

- **Single founder-gated review endpoint is the only path that can create or mutate invention rows.** All AI-proposed candidates land in `inventionCandidates` first; only `POST /candidates/:id/review` (approve/reject/duplicate/variation/improvement/merge/request_evidence) can promote one to a real `invention`. Do not add any other write path to the inventions table.
- **Audit log is append-only.** `auditEvents` rows are never updated or deleted; every mutating action writes one.
- **No embeddings API is available** through the Replit AI Integrations OpenAI proxy — semantic search/dedup uses grounded chat-completion calls (candidate proposal requires a verbatim excerpt + chunk index, or the model must return nothing) plus Jaccard title-similarity for duplicate detection, instead of vector search.
- **ZIP ingestion is static-analysis only** — uploaded project archives are never executed. The audit pipeline hard-limits decompression ratio, file count, and per-file size, and rejects path-traversal entries before touching disk.
- **DOCX export is real**: `docxGenerators.ts` builds 8 report types (invention disclosure, forensic report, contribution report, evidence report, timeline report, conflict report, publication plan, dissertation plan) live from the DB at generation time via the `docx` npm package, uploaded through the same object-storage flow as CSV/JSON/MD.
- **Research Intelligence (Phase 3)** adds: timeline events, Research DNA (domains/themes/contributions with founder-gated review), evidence quality scoring (AI-or-heuristic fallback), source conflict detection (heuristic Jaccard scan feeding the existing `sourceConflicts` table/founder-only resolve), duplicate/invention-comparison intelligence (grounded pairwise comparison), research gap scanning (deterministic DB-based), a read-only research-decisions memory log, and a citation library.
- **Publication planning (Phase 3)** adds publication candidates (require a canonical/approved research contribution, founder-only approval), dissertation plans, and book plans — chapters are stored as a single jsonb map per plan (edited as a unit), not one row per chapter, to avoid a large new table set for what is currently a planning aid.
- **Roles expanded to 7 values** (`FOUNDER, ADMIN, RESEARCH_REVIEWER, PATENT_REVIEWER, ACADEMIC_REVIEWER, CONTRIBUTOR, VIEWER`); only `FOUNDER` can change a user's role (`PATCH /users/:id/role`), and FOUNDER retains override authority over every review/approval action regardless of the acting reviewer's role.
- **No new Google OAuth scope was requested or activated in Phase 3.** The Drive Permissions page only reads/writes a local preferences table (consent-to-request-later + a dry-run preview of the current `drive.file` grant); actually requesting a broader scope is a disabled action requiring a separate, explicit step outside this app.
- **Trimmed Phase-1 schema**: the full enterprise data model was intentionally reduced to a small core table set for Phase 1; expand deliberately rather than resurrecting the larger draft schema.
- **Knowledge graph is one generic edge table (`entityLinks`), not one table per node type.** The constitution's node taxonomy (projects/repositories/files/classes/functions/mechanisms/inventions/research/books/patent families/publications/dissertation chapters/products) is satisfied by letting `sourceType`/`targetType` reference any stable string id, including ids from node types that don't have a dedicated table yet — avoids a migration per new node type.
- **Patent labels are workflow labels, never a patentability determination.** `inventions.patentLabel` only ever takes `none | invention_candidate | requires_prior_art_review | requires_patent_counsel`; nothing in the system may claim an invention "is patentable" — that judgment is reserved for patent counsel.
- **Google Drive is connected with the `drive.file` OAuth scope only** — it exposes files the user has explicitly opened/shared with this app, not a full recursive scan of their Drive. `/drive/files` + `/drive/import` are real (not mocked) but scoped to that grant; the UI discloses this rather than implying full-Drive sync.

## Product

- Upload arbitrary source files (txt/md/json/yaml/csv/pdf/docx/zip) to the Source Vault; each is parsed, chunked, and run through grounded AI to propose invention candidates with cited evidence excerpts.
- Upload a project ZIP for a forensic audit: static architecture summary, DB/API surface detection, security findings, sha256-based dedup, and duplicate-invention matching — never executes the code.
- Every AI-proposed candidate must be explicitly reviewed and actioned by the founder before it can become a registered invention.
- Invention Registry holds the permanent, evidence-linked record, with a lockable inventorship/AI-assistance disclosure per invention.
- Reconciliation dashboard tracks registered/verified counts against the declared 340+ total and flags discrepancies.
- Immutable audit log of every mutating action; export center generates real CSV/JSON/MD exports of the registry, project audits, and evidence bundles.
- Knowledge Graph page: manually connect any two entities (invention, source, project, book, patent family, publication, dissertation chapter, etc.) with a typed relation; every invention carries a patent-support label (invention candidate / requires prior-art review / requires patent counsel).
- Source Vault includes a Google Drive import panel (real API calls against the connected Drive account, scoped to `drive.file`-granted files) alongside direct upload.
- Research Intelligence page (tabs: Timeline, Contributions, Evidence Quality, Conflicts, Duplicate Intelligence, Research Gaps, Decision Memory, Citations) and Publication Planner page (tabs: Publications, Dissertation, Book) cover the Phase 3 research-DNA/publication subsystems.
- Role Management page (founder-only role changes) and Drive Permissions readiness page (consent tracking, no live scope change) round out Phase 3 admin surfaces.
- Exports page can generate real DOCX reports (8 types) in addition to CSV/JSON/MD.

## User preferences

- Proceed autonomously through the full non-negotiable Phase 1 scope without further scoping questions; deliver one complete report at the end covering architecture, features, security, tests, deferrals, and setup/deploy instructions.
- Same autonomy rule applies under the `docs/CONSTITUTION.md` execution policy for all later phases: do not ask routine implementation questions, keep executing Audit → Plan → Build → Verify → Fix → Retest → Report until the phase is done.

## Gotchas

- `pdf-parse` v2 exports a `PDFParse` class, not a default extraction function — instantiate and call its method, don't call the module as a function.
- Frontend generated hooks (`useGetProject`, `useGetInvention`, etc.) need an explicit generic type param and an explicit `queryKey` in `query.enabled` usage, or TS infers a `UseQueryOptions` shape that demands `queryKey` — see `project-detail.tsx` / `invention-detail.tsx` for the working pattern.
- Both `api-server` (previewPath `/api`) and `inventor-os` (previewPath `/`) are root-routed by the shared proxy, so the generated client's absolute `/api/...` URLs work with no `setBaseUrl` prefixing needed.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- `docs/CONSTITUTION.md` — the governing product/engineering constitution; consult before adding features or reinterpreting scope
