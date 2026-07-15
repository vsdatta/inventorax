---
name: Change-set as reused audit event
description: How InventoraX OS's source-change "change set" is stored without a new table.
---

When a directive asks for a new "immutable event/history record" for some existing action, check
whether a generic append-only log already exists before adding a dedicated table + migration.

InventoraX OS already has `audit_events` (entityType/entityId/action/metadata, append-only,
queryable at `GET /api/audit-events?entityType=&entityId=`). The source-change-detection feature
needed exactly this shape (immutable, filterable by owning entity), so it was implemented as one
more `action` value (`source_change_detected`) on that same table instead of a new
`source_change_events` table + new endpoint.

**Why:** Zero migration risk, automatic reuse of the existing UI (audit-events query hook) and
authorization (`requireAuth` already on that route), and it keeps "things that happened" in one
place instead of scattering immutable logs across several ad hoc tables.

**How to apply:** Before modeling a new "history/audit trail for X", check `lib/db/src/schema/
audit.ts`'s `auditEventsTable` (or any other existing append-only table with a generic
entityType/entityId/metadata shape) first. Only reach for a dedicated table when the new record
needs strongly-typed/queryable columns that a generic JSONB metadata blob can't reasonably serve
(e.g. columns other code needs to filter/join on relationally).
