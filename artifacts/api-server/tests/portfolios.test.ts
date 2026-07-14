import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, portfoliosTable } from "@workspace/db";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for GET /api/portfolios — the named-portfolio baseline
// endpoint that lets the corpus reconciliation effort track each portfolio's
// *declared* count honestly, even before any item-level records exist.

describe("GET /api/portfolios", () => {
  it("requires auth", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).get("/api/portfolios");
    expect(res.status).toBe(401);
  });

  it("seeds and returns the declared baseline for a known portfolio with 0 imported items", async () => {
    const res = await as(app, "test_founder").get("/api/portfolios");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.portfolios)).toBe(true);

    const aegis = res.body.portfolios.find(
      (p: { name: string }) => p.name === "AegisLayer",
    );
    expect(aegis).toBeDefined();
    expect(aegis.declaredCount).toBe(116);
    expect(aegis.declaredCountConfirmed).toBe(true);
    expect(aegis.importedCount).toBe(0);
    expect(aegis.matchedCount).toBe(0);
  });

  it("keeps RYVYNX and RYVYNX-SC as distinct rows that never auto-merge", async () => {
    const res = await as(app, "test_founder").get("/api/portfolios");
    expect(res.status).toBe(200);

    const ryvynx = res.body.portfolios.find(
      (p: { name: string }) => p.name === "RYVYNX",
    );
    const ryvynxSc = res.body.portfolios.find(
      (p: { name: string }) => p.name === "RYVYNX-SC",
    );
    expect(ryvynx).toBeDefined();
    expect(ryvynxSc).toBeDefined();
    expect(ryvynx.id).not.toBe(ryvynxSc.id);
    expect(ryvynx.relationshipNotes).toContain("RYVYNX-SC");
    expect(ryvynxSc.relationshipNotes).toContain("RYVYNX");
  });

  it("reports an unquantified portfolio honestly instead of fabricating a count", async () => {
    const res = await as(app, "test_founder").get("/api/portfolios");
    expect(res.status).toBe(200);

    const astovix = res.body.portfolios.find(
      (p: { name: string }) => p.name === "Astovix",
    );
    expect(astovix).toBeDefined();
    expect(astovix.declaredCount).toBeNull();
    expect(astovix.declaredCountConfirmed).toBe(false);
    expect(astovix.importedCount).toBe(0);
  });

  it("is idempotent across repeated calls — no duplicate rows are created", async () => {
    await as(app, "test_founder").get("/api/portfolios");
    await as(app, "test_founder").get("/api/portfolios");

    const rows = await db
      .select()
      .from(portfoliosTable)
      .where(eq(portfoliosTable.name, "LIFYNX"));
    expect(rows).toHaveLength(1);
  });
});
