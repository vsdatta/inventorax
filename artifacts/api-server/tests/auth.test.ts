import { describe, expect, it } from "vitest";
import app from "../src/app";
import { as } from "./helpers";

// This suite exercises the authorization model directly through the real
// Express app (no live HTTP server needed — supertest drives it in-process)
// using the NODE_ENV=test auth bypass. It never talks to Clerk.

describe("unauthenticated access is rejected", () => {
  const protectedGets = [
    "/api/projects",
    "/api/sources",
    "/api/candidates",
    "/api/inventions",
    "/api/exports",
    "/api/audit-events",
    "/api/storage/objects/does-not-matter",
  ];

  for (const url of protectedGets) {
    it(`GET ${url} -> 401 with no credentials`, async () => {
      const { default: request } = await import("supertest");
      const res = await request(app).get(url);
      expect(res.status).toBe(401);
    });
  }

  it("rejects a bogus/unseeded test user id even with the test-auth header", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app)
      .get("/api/projects")
      .set("x-test-auth", "1")
      .set("x-test-user-id", "not_a_real_test_user");
    expect(res.status).toBe(401);
  });
});

describe("role-based authorization", () => {
  it("VIEWER cannot create a source (403)", async () => {
    const res = await as(app, "test_viewer").post("/api/sources").send({
      filename: "x.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      sha256: "0".repeat(64),
      objectPath: "/objects/uploads/does-not-exist",
      sourceType: "txt",
    });
    expect(res.status).toBe(403);
  });

  it("CONTRIBUTOR can create a source (201)", async () => {
    const res = await as(app, "test_contributor").post("/api/sources").send({
      filename: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      sha256: "1".repeat(64),
      objectPath: "/objects/uploads/authz-fixture",
      sourceType: "txt",
    });
    expect(res.status).toBe(201);
    expect(res.body.uploadedBy).toBe("test_contributor");
  });

  it("VIEWER cannot review a candidate (403)", async () => {
    const res = await as(app, "test_viewer")
      .post("/api/candidates/cand_does_not_exist/review")
      .send({ action: "reject" });
    expect(res.status).toBe(403);
  });

  it("CONTRIBUTOR cannot review a candidate (403) — only reviewer/admin/founder", async () => {
    const res = await as(app, "test_contributor")
      .post("/api/candidates/cand_does_not_exist/review")
      .send({ action: "reject" });
    expect(res.status).toBe(403);
  });

  it("FOUNDER is implicitly allowed on reviewer-gated routes (404, not 403, for a missing id)", async () => {
    const res = await as(app, "test_founder")
      .post("/api/candidates/cand_does_not_exist/review")
      .send({ action: "reject" });
    // Role check passes; falls through to the "candidate not found" branch.
    expect(res.status).toBe(404);
  });
});

describe("object storage requires authentication", () => {
  it("GET /storage/objects/* is rejected for signed-out callers (regression: this was previously unauthenticated)", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).get("/api/storage/objects/uploads/anything");
    expect(res.status).toBe(401);
  });

  it("GET /storage/objects/* is reachable (past auth) for a signed-in user, 404s on a missing object", async () => {
    const res = await as(app, "test_viewer").get(
      "/api/storage/objects/uploads/definitely-does-not-exist-fixture",
    );
    expect(res.status).toBe(404);
  });
});
