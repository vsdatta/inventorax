import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db, inventionCandidatesTable, registryImportBatchesTable } from "@workspace/db";
import { apiAs, newId } from "./helpers";

// Milestone H3 (reconciliation flow, depends on F1-F3): portfolios are
// fixed seed data (see routes/portfolios.ts) — reconciliation is driven by
// registry-import rows landing as invention_candidates. This test imports
// one real CSV row against a seeded portfolio and confirms the
// reconciliation dashboard's counts move in response, end to end through
// real HTTP calls (no direct DB seeding of the reconciliation inputs).
test("registry import for a portfolio shows up in the reconciliation dashboard", async ({ request }) => {
  const portfoliosRes = await apiAs(request, "test_founder", "get", "/api/portfolios");
  expect(portfoliosRes.status()).toBe(200);
  const { portfolios } = await portfoliosRes.json();
  expect(portfolios.length).toBeGreaterThan(0);
  const portfolio = portfolios[0];

  const beforeRes = await apiAs(request, "test_founder", "get", "/api/portfolios/reconciliation");
  expect(beforeRes.status()).toBe(200);
  const before = (await beforeRes.json()).portfolios.find((p: { id: string }) => p.id === portfolio.id);
  expect(before).toBeTruthy();

  const originalId = `E2E-${Date.now()}`;
  const csv = `originalId,title,mechanism\n${originalId},E2E reconciliation fixture,A fixture row imported for reconciliation coverage\n`;
  const csvBuffer = Buffer.from(csv, "utf-8");

  const uploadUrlRes = await apiAs(request, "test_founder", "post", "/api/storage/uploads/request-url", {
    name: "reconciliation-fixture.csv",
    size: csvBuffer.length,
    contentType: "text/csv",
  });
  expect(uploadUrlRes.status()).toBe(200);
  const { uploadURL, objectPath } = await uploadUrlRes.json();

  const putRes = await request.put(uploadURL, {
    headers: { "Content-Type": "text/csv" },
    data: csvBuffer,
  });
  expect(putRes.ok()).toBe(true);

  const importRes = await apiAs(
    request,
    "test_founder",
    "post",
    `/api/portfolios/${portfolio.id}/registry-import`,
    { objectPath, filename: "reconciliation-fixture.csv" },
  );
  expect(importRes.status()).toBe(200);
  const importBody = await importRes.json();
  expect(importBody.imported.length).toBe(1);
  expect(importBody.errors.length).toBe(0);
  const candidateId = importBody.imported[0].id;

  const afterRes = await apiAs(request, "test_founder", "get", "/api/portfolios/reconciliation");
  expect(afterRes.status()).toBe(200);
  const after = (await afterRes.json()).portfolios.find((p: { id: string }) => p.id === portfolio.id);
  expect(after).toBeTruthy();
  expect(after.importedCount).toBe(before.importedCount + 1);
  expect(after.pendingCount).toBe(before.pendingCount + 1);

  // Cleanup — shared dev DB (see e2e/README.md).
  await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.id, candidateId));
  await db.delete(registryImportBatchesTable).where(eq(registryImportBatchesTable.id, importBody.batch.id));
});
