# VND Inventor Intelligence OS

The permanent research, invention-discovery, evidence-management, and
forensic-audit platform for Vikas Datta's (VND TECH LLC) full body of
inventive work — 340+ declared inventions, books, patents, source code, and
project archives. It ingests raw source material, uses grounded AI to propose
invention candidates, and only ever promotes a candidate to a registered
invention through an explicit founder review decision, with an immutable
audit trail behind every action.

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
- DB: PostgreSQL + Drizzle ORM (8 tables: users, sources, extractionJobs, projects, inventions, inventionCandidates, evidence, reviewDecisions, auditEvents, exports)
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
- `artifacts/inventor-os/src/pages/` — one file per screen (dashboard, source-vault, project-audits/-detail, candidate-review, invention-registry/-detail, reconciliation, audit-log, exports)

## Architecture decisions

- **Single founder-gated review endpoint is the only path that can create or mutate invention rows.** All AI-proposed candidates land in `inventionCandidates` first; only `POST /candidates/:id/review` (approve/reject/duplicate/variation/improvement/merge/request_evidence) can promote one to a real `invention`. Do not add any other write path to the inventions table.
- **Audit log is append-only.** `auditEvents` rows are never updated or deleted; every mutating action writes one.
- **No embeddings API is available** through the Replit AI Integrations OpenAI proxy — semantic search/dedup uses grounded chat-completion calls (candidate proposal requires a verbatim excerpt + chunk index, or the model must return nothing) plus Jaccard title-similarity for duplicate detection, instead of vector search.
- **ZIP ingestion is static-analysis only** — uploaded project archives are never executed. The audit pipeline hard-limits decompression ratio, file count, and per-file size, and rejects path-traversal entries before touching disk.
- **DOCX export intentionally throws "not yet implemented"** rather than silently degrading; CSV/JSON/MD exports are real and read from the live DB.
- **Trimmed Phase-1 schema**: the full enterprise data model was intentionally reduced to 8 core tables for Phase 1; expand deliberately rather than resurrecting the larger draft schema.

## Product

- Upload arbitrary source files (txt/md/json/yaml/csv/pdf/docx/zip) to the Source Vault; each is parsed, chunked, and run through grounded AI to propose invention candidates with cited evidence excerpts.
- Upload a project ZIP for a forensic audit: static architecture summary, DB/API surface detection, security findings, sha256-based dedup, and duplicate-invention matching — never executes the code.
- Every AI-proposed candidate must be explicitly reviewed and actioned by the founder before it can become a registered invention.
- Invention Registry holds the permanent, evidence-linked record, with a lockable inventorship/AI-assistance disclosure per invention.
- Reconciliation dashboard tracks registered/verified counts against the declared 340+ total and flags discrepancies.
- Immutable audit log of every mutating action; export center generates real CSV/JSON/MD exports of the registry, project audits, and evidence bundles.

## User preferences

- Proceed autonomously through the full non-negotiable Phase 1 scope without further scoping questions; deliver one complete report at the end covering architecture, features, security, tests, deferrals, and setup/deploy instructions.

## Gotchas

- `pdf-parse` v2 exports a `PDFParse` class, not a default extraction function — instantiate and call its method, don't call the module as a function.
- Frontend generated hooks (`useGetProject`, `useGetInvention`, etc.) need an explicit generic type param and an explicit `queryKey` in `query.enabled` usage, or TS infers a `UseQueryOptions` shape that demands `queryKey` — see `project-detail.tsx` / `invention-detail.tsx` for the working pattern.
- Both `api-server` (previewPath `/api`) and `inventor-os` (previewPath `/`) are root-routed by the shared proxy, so the generated client's absolute `/api/...` URLs work with no `setBaseUrl` prefixing needed.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
