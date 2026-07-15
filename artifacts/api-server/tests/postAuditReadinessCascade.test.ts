import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable, inventionsTable, commercializationReadinessTable } from "@workspace/db";
import { runProjectAudit } from "../src/lib/projectAudit";
import { newId } from "../src/lib/ids";
import { as, uploadTestObject } from "./helpers";
import app from "../src/app";

// Regression coverage for the automatic post-audit readiness cascade: once
// an audit reaches COMPLETE, any invention whose commercialization-readiness
// score has gone stale must be recomputed on its own — a founder should
// never have to separately visit the registry and click "Recompute stale
// scores" just because an audit happened to touch something.

async function createZipSource(zipBuffer: Buffer, filename: string) {
  const objectPath = await uploadTestObject(zipBuffer, "application/zip");
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename,
      mimeType: "application/zip",
      sizeBytes: zipBuffer.length,
      sha256,
      objectPath,
      sourceType: "zip",
      retentionMode: "retained",
    })
    .returning();
  return source;
}

async function seedInvention(title: string) {
  const [inv] = await db
    .insert(inventionsTable)
    .values({
      id: newId("inv"),
      title,
      description: "Post-audit cascade regression fixture",
      status: "VERIFIED",
      familyId: null,
      patentLabel: "none",
      inventorshipDisclosure: null,
      aiAssistanceUsed: "unknown",
      aiAssistanceNotes: null,
      createdFromCandidateId: null,
      lockedAt: null,
    })
    .returning();
  return inv;
}

describe("post-audit readiness cascade", () => {
  it("recomputes a stale invention's readiness score once an audit completes, with no manual trigger", async () => {
    const inv = await seedInvention("Cascade fixture invention");

    // Score it once, then make it stale purely by editing the invention row
    // (mirrors the existing staleness mechanics already covered elsewhere).
    const firstCompute = await as(app, "test_founder").post(
      `/api/inventions/${inv.id}/commercialization-readiness/compute`,
    );
    expect(firstCompute.status).toBe(201);
    const originalComputedAt = firstCompute.body.computedAt;

    await as(app, "test_admin")
      .patch(`/api/inventions/${inv.id}`)
      .send({ patentLabel: "requires_patent_counsel" });

    const staleGet = await as(app, "test_founder").get(
      `/api/inventions/${inv.id}/commercialization-readiness`,
    );
    expect(staleGet.body.stale).toBe(true);

    // Run a real, unrelated audit — the cascade must fire regardless of
    // whether this particular audit touched this particular invention.
    const zip = new AdmZip();
    zip.addFile("main.ts", Buffer.from("export const cascade = 1;\n"));
    const source = await createZipSource(zip.toBuffer(), "cascade-fixture.zip");
    const project = await db
      .insert(projectsTable)
      .values({
        id: newId("proj"),
        sourceId: source.id,
        name: "cascade-audit-test",
        retentionMode: "retained",
      })
      .returning();
    await runProjectAudit(project[0].id);
    const [refreshedProject] = await db.select().from(projectsTable).where(eq(projectsTable.id, project[0].id));
    expect(refreshedProject.status).toBe("completed");

    // No manual "compute" or "compute-stale" call in between — the score
    // must already be fresh purely from the audit completing.
    const afterAuditGet = await as(app, "test_founder").get(
      `/api/inventions/${inv.id}/commercialization-readiness`,
    );
    expect(afterAuditGet.status).toBe(200);
    expect(afterAuditGet.body.stale).toBe(false);
    expect(new Date(afterAuditGet.body.computedAt).getTime()).toBeGreaterThan(
      new Date(originalComputedAt).getTime(),
    );

    const rows = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, inv.id));
    expect(rows).toHaveLength(2);

    await db.delete(commercializationReadinessTable).where(eq(commercializationReadinessTable.inventionId, inv.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
  }, 60_000);
});
