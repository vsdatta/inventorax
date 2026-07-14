import { describe, expect, it } from "vitest";
import app from "../src/app";
import { as } from "./helpers";

// Regression coverage for the Drive Permissions page (Task: "Fix Drive
// Permissions section"). Exercises the real GET/PUT round trip through the
// NODE_ENV=test auth bypass so the frontend's loading/error/data states can
// be trusted to reflect real backend behavior.

describe("drive permissions", () => {
  it("GET /api/drive-permissions requires auth", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).get("/api/drive-permissions");
    expect(res.status).toBe(401);
  });

  it("GET returns sane defaults for a user with no saved preferences", async () => {
    const res = await as(app, "test_academic_reviewer").get("/api/drive-permissions");
    expect(res.status).toBe(200);
    expect(res.body.currentScope).toEqual(["drive.file"]);
    expect(res.body.consentGiven).toBe("no");
    expect(typeof res.body.dryRunPreview.filesVisibleUnderCurrentScope).toBe("number");
    expect(typeof res.body.dryRunPreview.explanation).toBe("string");
  });

  it("PUT persists consent and GET reflects it afterwards (survives a refetch)", async () => {
    const put = await as(app, "test_patent_reviewer")
      .put("/api/drive-permissions")
      .send({ consentGiven: "yes" });
    expect(put.status).toBe(200);
    expect(put.body.consentGiven).toBe("yes");
    expect(put.body.consentAt).not.toBeNull();

    const get = await as(app, "test_patent_reviewer").get("/api/drive-permissions");
    expect(get.status).toBe(200);
    expect(get.body.consentGiven).toBe("yes");

    // Toggle back off and confirm it round-trips too.
    const putOff = await as(app, "test_patent_reviewer")
      .put("/api/drive-permissions")
      .send({ consentGiven: "no" });
    expect(putOff.status).toBe(200);
    expect(putOff.body.consentGiven).toBe("no");
  });

  it("PUT rejects an invalid body (400)", async () => {
    const res = await as(app, "test_contributor")
      .put("/api/drive-permissions")
      .send({ consentGiven: "maybe" });
    expect(res.status).toBe(400);
  });
});
