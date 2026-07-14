---
name: No interactive browser automation tool
description: Screenshot tool is capture-only (no click/type); Clerk-gated pages can't be driven through sign-in for true UI E2E.
---

There is no click/type/form-fill tool available — `Screenshot` only captures a static image of the current page. For Clerk-auth-gated apps, this means you cannot sign in through the browser to exercise authenticated UI flows end-to-end.

**Why:** Attempted to verify a Clerk-gated dashboard page after a fix; the preview only ever showed the sign-in screen since there's no way to submit credentials or a verification code through the toolset.

**How to apply:** For authenticated-flow verification, prefer backend-level tests using the project's `NODE_ENV=test` + `x-test-auth`/`x-test-user-id` bypass (see `tests/helpers.ts` `as()` helper in api-server) to exercise the real route logic end-to-end, plus `tsc --noEmit` and a screenshot of whatever is reachable unauthenticated. Don't claim full browser E2E verification when only the sign-in screen was actually observable.
