---
name: Reusing existing tables for new features
description: When a new subsystem overlaps an existing table/enum (e.g. source conflict detection reusing the sourceConflicts table), reuse it rather than adding a parallel one, and check generated enums before hand-writing frontend options.
---

When building a new feature that conceptually overlaps an existing table
(e.g. a "conflict detection" subsystem when a `sourceConflicts` table with a
status enum already existed from an earlier phase), reuse the existing table
and its enum rather than creating a second parallel concept.

**Why:** Avoids duplicate/inconsistent conflict states, keeps one founder
review queue instead of two, and prevents the frontend from being written
against invented status strings that don't match what the server actually
persists.

**How to apply:** Before writing frontend `Select`/enum option lists for any
resource, grep the generated `api.schemas.ts` for the actual exported enum
object (e.g. `SourceConflictStatus`, `SourceConflictResolveInputStatus`) and
use those literal values — don't guess snake_case values that feel natural;
the real enum is often SCREAMING_CASE from an earlier phase.
