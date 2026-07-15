---
name: requireRole always implicitly allows FOUNDER
description: The requireRole(allowed) middleware grants access to FOUNDER regardless of whether FOUNDER is in the allowed list — relevant to any authorization-matrix design/audit.
---

`requireRole([...roles])` in this app's middleware always implicitly permits the FOUNDER
role in addition to whatever roles are listed, because FOUNDER is the apex/owner role.
So `requireRole(["ADMIN"])` in practice means "ADMIN or FOUNDER," not "ADMIN only."

**Why:** FOUNDER is the single-owner role for this app (new signups are JIT-provisioned as
FOUNDER by default) and is treated as a superset of every other role's permissions by
design — route-level role lists are written for the *other* roles that should be admitted,
not as an exhaustive list of everyone who can access the route.

**How to apply:** when writing or auditing an authorization matrix, don't add FOUNDER to a
`requireRole([...])` list "for completeness" and don't flag its absence as a bug — verify
the actual middleware behavior (or existing tests) before concluding a route is
under-permissioned for the founder.
