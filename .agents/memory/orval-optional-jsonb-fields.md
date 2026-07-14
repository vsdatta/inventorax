---
name: Orval optional jsonb fields
description: Generated Zod input types treat untyped/jsonb OpenAPI schema fields as optional even when marked required, so DB inserts can receive undefined.
---

When an OpenAPI request body schema has a field typed as a bare object/array
(e.g. a jsonb column like `chapters` on a plan, or `locator` on a citation)
without a fully-specified nested schema, Orval's generated Zod validator
treats it as optional in the TypeScript type — regardless of whether the
OpenAPI spec marks it `required`.

**Why:** Orval can't generate a precise Zod shape for an untyped/`{}`-schema
object, so it falls back to `.optional()` for that field in the inferred
TS type, even though the spec's `required` array still lists it.

**How to apply:** When inserting a row whose column is `NOT NULL` (or your
DB layer expects a default), add an explicit fallback at the call site —
e.g. `chapters: body.data.chapters ?? []`, `locator: body.data.locator ?? {}`
— rather than trusting the generated type to guarantee presence.
