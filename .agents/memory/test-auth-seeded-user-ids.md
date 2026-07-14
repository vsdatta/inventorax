---
name: Test auth requires real seeded TestUserId values
description: Writing API tests with the `as(app, <id>)` test-auth helper requires a real seeded test user id, or every request 401s.
---

The test-auth middleware only recognizes a fixed set of seeded `TestUserId` values
(defined in the api-server's test auth middleware). Passing any other string
(e.g. an invented persona name like `"founder_alice"`) is deliberately rejected
with 401, not silently mapped to a real user.

**Why:** this is intentional — it stops authz tests from silently no-op'ing
against an unrecognized identity that would bypass role checks.

**How to apply:** when writing new API tests that call the `as(app, id)` helper,
use one of the actual seeded ids (e.g. `test_founder`, `test_admin`,
`test_research_reviewer`, `test_patent_reviewer`, `test_academic_reviewer`,
`test_contributor`, `test_viewer` — confirm the current list in the test-auth
middleware since it may grow). A wall of 401s where 200/201 was expected across
many otherwise-unrelated tests is a strong signal this is the cause, not a real
authz bug.
