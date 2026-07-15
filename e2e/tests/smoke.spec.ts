import { test, expect } from "@playwright/test";

// Foundation smoke test for the E2E scaffold (Milestone H1). It proves the
// full loop works — dev-mode API server + seeded identity auth bypass +
// Playwright — without driving a real Clerk sign-in flow, which the backend
// intentionally has no bypass for outside its own seeded-identity mechanism.
//
// This talks to the API server directly (the source of truth for every
// "page" of data the frontend renders) rather than a browser page, because
// the frontend has no equivalent test-auth bypass for the Clerk-gated UI
// yet — see e2e/README.md for the reasoning and what a future task would
// need to add to drive real browser flows.
test.describe("seeded-identity auth bypass", () => {
  test("unauthenticated request is rejected", async ({ request }) => {
    const res = await request.get("/api/inventions");
    expect(res.status()).toBe(401);
  });

  test("an unknown test identity is rejected, not silently accepted", async ({ request }) => {
    const res = await request.get("/api/inventions", {
      headers: { "x-test-auth": "1", "x-test-user-id": "not_a_real_seeded_id" },
    });
    expect(res.status()).toBe(401);
  });

  test("test_founder can load an authenticated page's data end-to-end", async ({ request }) => {
    const res = await request.get("/api/inventions", {
      headers: { "x-test-auth": "1", "x-test-user-id": "test_founder" },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
  });
});
