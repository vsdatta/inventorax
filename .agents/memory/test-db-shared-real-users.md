---
name: Test suite shares the real dev DB with real seeded users
description: Backend vitest tests run against the actual dev Postgres, which carries real FOUNDER/ADMIN users beyond the seeded test personas — role-based fan-out assertions must check "contains", not exact set.
---

There is no separate ephemeral test database in this workspace (see
`artifacts/api-server/vitest.config.ts` comment). Any query that selects users by
role (e.g. "all FOUNDER + ADMIN users") will also pick up real, pre-existing accounts
in the dev DB, not just the `test_*` personas seeded by `seedTestUsers()`.

**Why:** A test asserting `recipients === ["test_admin", "test_founder"]` will fail
nondeterministically depending on how many real users with those roles already exist.

**How to apply:** When a test fans out to "every user with role X", assert the test
personas are *included* in the result (and that personas with disallowed roles are
*excluded*), never assert an exact recipient list or exact row count.
