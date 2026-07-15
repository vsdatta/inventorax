import { test, expect } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db, sourcesTable, extractionJobsTable } from "@workspace/db";
import { apiAs, newId } from "./helpers";

// Milestone H3 (role-permission check): confirms a lower-privilege role
// (VIEWER) is genuinely rejected by the API for a founder/contributor-only
// action, not just that a backend unit test mocks the check. Archiving a
// source requires CONTRIBUTOR|RESEARCH_REVIEWER|ADMIN (VIEWER is not in
// that list, and FOUNDER bypasses every requireRole check) — see
// requireRole(["CONTRIBUTOR", "RESEARCH_REVIEWER", "ADMIN"]) on
// POST /sources/:id/archive in routes/sources.ts.
test("a viewer cannot archive a source; a founder can", async ({ request }) => {
  const sourceRes = await apiAs(request, "test_founder", "post", "/api/sources", {
    filename: `role-check-${newId("src")}.txt`,
    mimeType: "text/plain",
    sizeBytes: 0,
    sha256: "0".repeat(64),
    objectPath: "/objects/nonexistent-for-role-check",
    sourceType: "txt",
  });
  expect(sourceRes.status()).toBe(201);
  const source = await sourceRes.json();

  const viewerAttempt = await apiAs(request, "test_viewer", "post", `/api/sources/${source.id}/archive`, {});
  expect(viewerAttempt.status()).toBe(403);

  const unchangedRes = await apiAs(request, "test_founder", "get", `/api/sources/${source.id}`);
  const unchanged = await unchangedRes.json();
  expect(unchanged.status).not.toBe("archived");

  const founderAttempt = await apiAs(request, "test_founder", "post", `/api/sources/${source.id}/archive`, {});
  expect(founderAttempt.status()).toBe(200);
  const archived = await founderAttempt.json();
  expect(archived.status).toBe("archived");

  // Cleanup — shared dev DB (see e2e/README.md).
  await db.delete(extractionJobsTable).where(eq(extractionJobsTable.sourceId, source.id));
  await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
});
