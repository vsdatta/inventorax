---
name: Orval-generated hook enabled/queryKey quirk
description: Passing only `{ query: { enabled } }` to a single-item Orval-generated React Query hook can fail typecheck depending on TS inference.
---

For Orval-generated `useGetX(id, options)` hooks (single-item fetch, not
list), passing `{ query: { enabled: someBoolean } }` without pinning the
generic type parameter can make TypeScript infer a `UseQueryOptions` shape
that requires an explicit `queryKey`, producing a `TS2741` error even though
`queryKey` is normally optional/auto-derived.

**Why:** hit this building conditional (`enabled: Boolean(id)`) queries for
detail pages fed by a route param that may briefly be undefined.

**How to apply:** when this happens, pin the hook's `TData` generic
explicitly (e.g. `useGetProject<Project>(id, { query: { enabled, queryKey:
['project', id] } })`) instead of fighting the inference — cheaper than
debugging the generic defaults in the generated file.
