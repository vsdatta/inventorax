import { test, expect, type APIRequestContext } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import AdmZip from "adm-zip";
import { db, inventionCandidatesTable, inventionsTable } from "@workspace/db";

const newId = (prefix: string) => `${prefix}_${randomUUID()}`;

// Milestone H2: the core founder happy path, signed in as the seeded
// `test_founder` identity (FOUNDER bypasses every role check — see
// requireRole.ts — so one identity covers the whole chain). Every step
// below is a real HTTP call against the live NODE_ENV=test API server; the
// only exception is seeding one invention_candidates row directly (see
// step 5) — the AI-driven candidate extraction step is inherently
// non-deterministic (a real LLM decides whether anything "genuinely"
// qualifies), so asserting on its output would make this suite flaky.
// Everything downstream of that seed (review → approve → invention →
// export) is exercised for real.

const AUTH_HEADERS = { "x-test-auth": "1", "x-test-user-id": "test_founder" };

async function api(request: APIRequestContext, method: "get" | "post", url: string, body?: unknown) {
  const res = await request[method](url, {
    headers: AUTH_HEADERS,
    ...(body !== undefined ? { data: body } : {}),
  });
  return res;
}

test.describe.configure({ mode: "serial" });

test("founder happy path: cloud link preview -> upload -> audit -> review -> export", async ({ request }) => {
  // 1. Paste a cloud link and preview it (real call to the public GitHub
  // API; this repo is GitHub's own long-standing test fixture).
  const preview = await api(request, "post", "/api/cloud-links/preview", {
    url: "https://github.com/octocat/Hello-World",
  });
  expect(preview.status()).toBe(200);
  const previewBody = await preview.json();
  expect(previewBody.recognized).toBe(true);
  expect(previewBody.linkType).toBe("github_repo");

  // 2. Upload a source directly (fast + deterministic, unlike importing the
  // previewed link, which would require downloading a real zip from
  // GitHub on every run).
  const zip = new AdmZip();
  zip.addFile(
    "src/rateLimiter.ts",
    Buffer.from(
      "// A token-bucket rate limiter with per-tenant burst allowances.\n" +
        "export class TenantBurstLimiter {\n" +
        "  private tokens = new Map<string, number>();\n" +
        "  tryConsume(tenantId: string, cost: number): boolean {\n" +
        "    const available = this.tokens.get(tenantId) ?? 10;\n" +
        "    if (available < cost) return false;\n" +
        "    this.tokens.set(tenantId, available - cost);\n" +
        "    return true;\n" +
        "  }\n" +
        "}\n",
    ),
  );
  zip.addFile("README.md", Buffer.from("# Fixture project for the E2E happy path\n"));
  const zipBuffer = zip.toBuffer();
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");

  const uploadUrlRes = await api(request, "post", "/api/storage/uploads/request-url", {
    name: "happy-path-fixture.zip",
    size: zipBuffer.length,
    contentType: "application/zip",
  });
  expect(uploadUrlRes.status()).toBe(200);
  const { uploadURL, objectPath } = await uploadUrlRes.json();

  const putRes = await request.put(uploadURL, {
    headers: { "Content-Type": "application/zip" },
    data: zipBuffer,
  });
  expect(putRes.ok()).toBe(true);

  const sourceRes = await api(request, "post", "/api/sources", {
    filename: "happy-path-fixture.zip",
    mimeType: "application/zip",
    sizeBytes: zipBuffer.length,
    sha256,
    objectPath,
    sourceType: "zip",
  });
  expect(sourceRes.status()).toBe(201);
  const source = await sourceRes.json();

  // 3. Trigger analysis (a real project audit — runs the actual extraction
  // pipeline, including a live AI call for code intelligence).
  const projectRes = await api(request, "post", "/api/projects", {
    sourceId: source.id,
    name: `E2E happy path ${Date.now()}`,
  });
  expect(projectRes.status()).toBe(201);
  const createdProject = await projectRes.json();

  // 4. Poll until the audit finishes, then inspect the resulting
  // intelligence (deterministic fields only — file count comes straight
  // from the zip we built, not from the AI).
  let project = createdProject;
  await expect
    .poll(
      async () => {
        const res = await api(request, "get", `/api/projects/${createdProject.id}`);
        project = await res.json();
        return project.status;
      },
      { message: "waiting for project audit to finish", timeout: 60_000, intervals: [1000] },
    )
    .toMatch(/^(completed|failed)$/);

  expect(project.status).toBe("completed");
  expect(project.fileCount).toBe(2);

  const candidatesRes = await api(request, "get", `/api/candidates?projectId=${createdProject.id}`);
  expect(candidatesRes.status()).toBe(200);
  expect(Array.isArray(await candidatesRes.json())).toBe(true);

  // 5. Guarantee a candidate exists to review, without depending on what
  // the AI decided for this particular fixture (see file header).
  const [seededCandidate] = await db
    .insert(inventionCandidatesTable)
    .values({
      id: newId("cand"),
      projectId: createdProject.id,
      sourceId: source.id,
      title: "Per-tenant burst-aware rate limiting",
      description:
        "A token-bucket limiter keyed per tenant, allowing configurable burst " +
        "cost per request rather than a flat per-request decrement.",
      rationale: "Seeded for E2E coverage of the review/approve/export chain.",
      status: "pending",
      origin: "audit_extracted",
    })
    .returning();

  // 6. Approve the candidate — the one endpoint allowed to create an
  // invention (see candidates.ts).
  const reviewRes = await api(request, "post", `/api/candidates/${seededCandidate.id}/review`, {
    action: "approve",
  });
  expect(reviewRes.status()).toBe(200);
  const reviewedCandidate = await reviewRes.json();
  expect(reviewedCandidate.status).toBe("approved");

  const [invention] = await db
    .select()
    .from(inventionsTable)
    .where(eq(inventionsTable.createdFromCandidateId, seededCandidate.id));
  expect(invention).toBeTruthy();
  expect(invention.status).toBe("DECLARED_UNVERIFIED");

  // 7. Export a report covering the new invention.
  const exportRes = await api(request, "post", "/api/exports", {
    exportType: "json",
    scope: "invention_registry",
  });
  expect(exportRes.status()).toBe(201);
  const exportRow = await exportRes.json();
  expect(exportRow.status).toBe("completed");
  expect(typeof exportRow.objectPath).toBe("string");
  expect(exportRow.objectPath.length).toBeGreaterThan(0);

  // Cleanup: this suite creates real rows against the shared dev DB (there
  // is no ephemeral test infra in this workspace — see e2e/README.md).
  await db.delete(inventionsTable).where(eq(inventionsTable.id, invention.id));
  await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.id, seededCandidate.id));
});
