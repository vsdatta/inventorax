# E2E (Playwright)

Milestone H1 scaffold. Runs Playwright against a dedicated `NODE_ENV=test`
instance of the API server, authenticated via the same seeded-identity
bypass the vitest suite uses (`x-test-auth` / `x-test-user-id`, see
`../artifacts/api-server/src/middlewares/testAuth.ts`).

## Run it

```
pnpm --filter @workspace/e2e run test
```

This is fully self-contained and CI-runnable:
- `globalSetup` seeds the synthetic test identities (`test_founder`, etc.)
  directly in the database.
- `webServer` boots `artifacts/api-server` with `NODE_ENV=test` on a
  dedicated port (`8099` by default, override with `E2E_API_PORT`) — this is
  a separate process from the `artifacts/api-server` dev workflow, which
  must stay on `NODE_ENV=development` so the app keeps working normally in
  the preview pane while this suite runs.
- The one smoke test hits an authenticated API route
  (`GET /api/inventions`) as `test_founder` and confirms it returns real
  data, plus two negative cases (no auth, unknown test identity) proving the
  bypass fails closed.

## Why this tests the API directly instead of a browser page

The frontend (`artifacts/inventor-os`) is gated by a real Clerk sign-in —
there is currently no frontend-side equivalent of the backend's
`x-test-auth` bypass, and driving an actual Clerk sign-in from CI (real
credentials, email verification, etc.) is exactly what this task was scoped
to avoid. Every page in the app is a thin view over an authenticated API
route, so exercising that route with the seeded identity is a genuine
end-to-end check of the same auth path the UI depends on, without fighting
Clerk in a headless browser.

**If a future task (H2/H3) needs real browser flows** (e.g. "sign in, then
click through the UI"), it will need to add one of:
- A frontend-only, non-production test-auth shim (mirroring
  `testAuth.ts`) that a `VITE_E2E_TEST_AUTH`-style flag can activate to skip
  `ClerkProvider` and render the authenticated app directly for a seeded
  identity, or
- Clerk's official `@clerk/testing` package with real (non-production) test
  accounts, if the team wants to test the actual sign-in UI itself.

Until then, add new specs to `tests/` following the same pattern: hit the
relevant `/api/...` route(s) with `x-test-auth: 1` /
`x-test-user-id: <seeded id>` headers and assert on the response.

## Adding a new seeded identity

Seeded identities live in `artifacts/api-server/src/middlewares/testAuth.ts`
(`TEST_USER_IDS`) — add there, not here. This package always seeds whatever
that file exports.
