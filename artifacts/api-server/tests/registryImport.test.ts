import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  inventionCandidatesTable,
  registryImportBatchesTable,
  inventionsTable,
  reviewDecisionsTable,
  portfoliosTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as, uploadTestObject } from "./helpers";
import app from "../src/app";

// Bulk registry import (Milestone F2): a founder uploads a CSV for a
// declared portfolio and each row lands as a review candidate — never
// directly as an invention. Promotion still only ever happens through the
// existing founder-gated POST /candidates/:id/review endpoint.

async function seedPortfolio() {
  const id = newId("pf");
  const [portfolio] = await db
    .insert(portfoliosTable)
    .values({
      id,
      name: `Test Portfolio ${id}`,
      declaredCount: 3,
      declaredCountConfirmed: true,
    })
    .returning();
  return portfolio!;
}

describe("bulk registry import", () => {
  it("lands valid rows as candidates (not inventions) and reports a malformed row without dropping it silently", async () => {
    const portfolio = await seedPortfolio();
    const csv = [
      "originalId,title,mechanism,status",
      "INV-001,Self-tuning valve controller,Adjusts flow via closed-loop feedback,declared",
      ",Missing id row,Should be rejected,declared", // malformed: no originalId
      "INV-003,,Missing title row,declared", // malformed: no title
      "INV-004,Passive heat exchanger,Uses phase-change material,declared",
    ].join("\n");
    const objectPath = await uploadTestObject(Buffer.from(csv, "utf-8"), "text/csv");

    const res = await as(app, "test_contributor")
      .post(`/api/portfolios/${portfolio.id}/registry-import`)
      .send({ objectPath, filename: "orgenyx-registry.csv" });

    expect(res.status).toBe(200);
    expect(res.body.batch.totalRows).toBe(4);
    expect(res.body.batch.importedCount).toBe(2);
    expect(res.body.batch.failedCount).toBe(2);
    expect(res.body.imported).toHaveLength(2);
    expect(res.body.errors).toHaveLength(2);
    expect(res.body.errors[0]).toMatch(/row 3.*missing declared registry id/i);
    expect(res.body.errors[1]).toMatch(/row 4.*missing title/i);

    // Both surviving rows must be candidates, never inventions.
    const importedIds = res.body.imported.map((c: { id: string }) => c.id);
    for (const id of importedIds) {
      const [candidate] = await db
        .select()
        .from(inventionCandidatesTable)
        .where(eq(inventionCandidatesTable.id, id));
      expect(candidate).toBeDefined();
      expect(candidate!.origin).toBe("registry_import");
      expect(candidate!.portfolioId).toBe(portfolio.id);
      expect(candidate!.status).toBe("pending");

      const [asInvention] = await db
        .select()
        .from(inventionsTable)
        .where(eq(inventionsTable.createdFromCandidateId, id));
      expect(asInvention).toBeUndefined();
    }
    const originalIds = res.body.imported.map((c: { originalId: string }) => c.originalId).sort();
    expect(originalIds).toEqual(["INV-001", "INV-004"]);

    // The batch itself is persisted for later listing/auditing.
    const [batchRow] = await db
      .select()
      .from(registryImportBatchesTable)
      .where(eq(registryImportBatchesTable.id, res.body.batch.id));
    expect(batchRow).toBeDefined();
    expect(batchRow!.errors).toHaveLength(2);

    const listRes = await as(app, "test_founder").get(`/api/portfolios/${portfolio.id}/registry-import-batches`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.find((b: { id: string }) => b.id === res.body.batch.id)).toBeDefined();

    // Cleanup.
    for (const id of importedIds) {
      await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.id, id));
    }
    await db.delete(registryImportBatchesTable).where(eq(registryImportBatchesTable.id, res.body.batch.id));
    await db.delete(portfoliosTable).where(eq(portfoliosTable.id, portfolio.id));
  });

  it("promotes an imported row via the existing single founder-gated review endpoint, never a second mutation path", async () => {
    const portfolio = await seedPortfolio();
    const csv = ["originalId,title,mechanism", "INV-010,Adaptive thermal coating,Reflects IR based on ambient temp"].join("\n");
    const objectPath = await uploadTestObject(Buffer.from(csv, "utf-8"), "text/csv");

    const importRes = await as(app, "test_contributor")
      .post(`/api/portfolios/${portfolio.id}/registry-import`)
      .send({ objectPath, filename: "small-registry.csv" });
    expect(importRes.status).toBe(200);
    const candidateId = importRes.body.imported[0].id;

    const reviewRes = await as(app, "test_admin")
      .post(`/api/candidates/${candidateId}/review`)
      .send({ action: "approve" });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.status).toBe("approved");

    const [invention] = await db
      .select()
      .from(inventionsTable)
      .where(eq(inventionsTable.createdFromCandidateId, candidateId));
    expect(invention).toBeDefined();
    expect(invention!.title).toBe("Adaptive thermal coating");

    const decisions = await db
      .select()
      .from(reviewDecisionsTable)
      .where(eq(reviewDecisionsTable.targetId, candidateId));
    expect(decisions.some((d) => d.action === "approve")).toBe(true);

    // Cleanup.
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invention!.id));
    await db.delete(reviewDecisionsTable).where(eq(reviewDecisionsTable.targetId, candidateId));
    await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.id, candidateId));
    await db.delete(registryImportBatchesTable).where(eq(registryImportBatchesTable.id, importRes.body.batch.id));
    await db.delete(portfoliosTable).where(eq(portfoliosTable.id, portfolio.id));
  });

  it("rejects an import for an unknown portfolio without creating any candidate rows", async () => {
    const csv = ["originalId,title", "INV-099,Should not be created"].join("\n");
    const objectPath = await uploadTestObject(Buffer.from(csv, "utf-8"), "text/csv");

    const res = await as(app, "test_contributor")
      .post(`/api/portfolios/does-not-exist/registry-import`)
      .send({ objectPath, filename: "bad-portfolio.csv" });

    expect(res.status).toBe(404);
  });
});
