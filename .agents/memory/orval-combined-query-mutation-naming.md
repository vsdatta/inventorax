---
name: Orval generated naming for combined query-param and mutation-body schemas
description: The exact naming convention orval produces for list-endpoint query params and bulk/mutation body schemas, so you don't have to guess or grep blindly.
---

For a `GET /resource` list endpoint with multiple optional query params defined inline in
the OpenAPI path (not a named `$ref` schema), orval's zod generator names the combined
params schema `List<Resource>QueryParams` (e.g. `ListRevisionInboxQueryParams`) — it does
not reuse individual param names.

For a `POST` mutation body, the generated zod schema is named
`<Verb><Resource>Body` (e.g. `BulkRejectRevisionInboxItemsBody`,
`BulkAssignRevisionInboxReviewerBody`), matching the OpenAPI `operationId` casing, and the
matching react-query hook is `use<Verb><Resource>` (e.g. `useBulkRejectRevisionInboxItems`).
List/summary GET hooks follow the same pattern: `useListRevisionInbox`,
`useGetRevisionInboxSummary`.

**Why:** confirmed by inspecting generated output after a real codegen run — this isn't
inferable from the OpenAPI spec alone, since the generated names depend on orval's own
title-casing of the `operationId`, not the path or schema `$ref` names.

**How to apply:** after adding new paths/schemas to `openapi.yaml` and running the
package's `codegen` script, grep the generated `api.ts`/hooks file for the exact name
before importing it in route or frontend code — don't guess from the OpenAPI operationId
spelling.

Also: `DocxExportInput`/similar request-body enums do **not** automatically pick up new
values added elsewhere (e.g. a `DocxReportCounts` response schema) — each enum in the spec
that lists report/report-type values must be extended independently, or codegen silently
keeps the old enum and requests for new values 400 at runtime even though counts/labels
elsewhere already know about them.
