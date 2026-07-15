import { describe, expect, it } from "vitest";
import {
  db,
  inventionsTable,
  evidenceItemsTable,
  sourcesTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for Task 79 ("Add automated coverage so an empty
// registry or evidence bundle always warns before export"). Task 75 added a
// sparse-data notice to generateExport() for invention_registry and
// evidence_bundle scopes, but exportMatrix.test.ts only ever asserted the
// export *completes* -- nothing failed if a future refactor silently
// dropped the warning text/behavior itself. This suite asserts the notice
// content directly, for both the "empty" and "has data" cases.
//
// invention_registry (and evidence_bundle without a scopeId) query their
// whole table with no per-test isolation (see vitest.config.ts -- this
// suite hits the real dev DB), so the "empty" assertions there check the
// *actual* current row count rather than assuming zero, exactly like the
// sibling docxEmptyDataWarning.test.ts suite. The evidence_bundle *scoped*
// case (scopeId = an inventionId) is deterministic regardless of other
// tests' data, since it's filtered to one freshly-created invention id.

const FORMATS = ["csv", "json", "md"] as const;

async function seedSource() {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_founder",
      origin: "upload",
      filename: "sparse-warning.zip",
      mimeType: "application/zip",
      sizeBytes: 10,
      sha256: newId("sha").padEnd(64, "0"),
      objectPath: "/objects/uploads/does-not-exist-sparse-warning-test",
      sourceType: "zip",
    })
    .returning();
  return source;
}

describe("export center: sparse-data notice regression coverage", () => {
  it("invention_registry export notice reflects the actual invention data state", async () => {
    const rows = await db.select().from(inventionsTable);
    const isEmpty = rows.length === 0;

    for (const exportType of FORMATS) {
      const res = await as(app, "test_founder")
        .post("/api/exports")
        .send({ exportType, scope: "invention_registry" });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("completed");

      if (isEmpty) {
        expect(typeof res.body.note).toBe("string");
        expect(res.body.note.length).toBeGreaterThan(0);
      } else {
        expect(res.body.note ?? null).toBeNull();
      }
    }
  });

  it("invention_registry export sets no notice once at least one invention exists", async () => {
    await db.insert(inventionsTable).values({
      id: newId("inv"),
      title: "Sparse-warning regression fixture invention",
      description: "Seeded solely to guarantee a non-empty registry.",
    });

    for (const exportType of FORMATS) {
      const res = await as(app, "test_founder")
        .post("/api/exports")
        .send({ exportType, scope: "invention_registry" });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("completed");
      expect(res.body.note ?? null).toBeNull();
    }
  });

  it("evidence_bundle export (unscoped) notice reflects the actual evidence data state", async () => {
    const rows = await db.select().from(evidenceItemsTable);
    const isEmpty = rows.length === 0;

    for (const exportType of FORMATS) {
      const res = await as(app, "test_founder")
        .post("/api/exports")
        .send({ exportType, scope: "evidence_bundle" });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("completed");

      if (isEmpty) {
        expect(typeof res.body.note).toBe("string");
        expect(res.body.note.length).toBeGreaterThan(0);
      } else {
        expect(res.body.note ?? null).toBeNull();
      }
    }
  });

  it("evidence_bundle export scoped to an invention with no evidence always sets a notice", async () => {
    const [invention] = await db
      .insert(inventionsTable)
      .values({
        id: newId("inv"),
        title: "Sparse-warning regression fixture invention (no evidence)",
        description: "Freshly created so it is guaranteed to have zero evidence rows.",
      })
      .returning();

    for (const exportType of FORMATS) {
      const res = await as(app, "test_founder")
        .post("/api/exports")
        .send({ exportType, scope: "evidence_bundle", scopeId: invention.id });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("completed");
      expect(typeof res.body.note).toBe("string");
      expect(res.body.note.length).toBeGreaterThan(0);
    }
  });

  it("evidence_bundle export scoped to an invention with evidence sets no notice", async () => {
    const [invention] = await db
      .insert(inventionsTable)
      .values({
        id: newId("inv"),
        title: "Sparse-warning regression fixture invention (with evidence)",
        description: "Has one evidence row seeded below.",
      })
      .returning();
    const source = await seedSource();
    await db.insert(evidenceItemsTable).values({
      id: newId("ev"),
      inventionId: invention.id,
      sourceId: source.id,
      excerpt: "Fixture excerpt proving this invention has real evidence.",
      sourceSha256: source.sha256,
    });

    for (const exportType of FORMATS) {
      const res = await as(app, "test_founder")
        .post("/api/exports")
        .send({ exportType, scope: "evidence_bundle", scopeId: invention.id });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("completed");
      expect(res.body.note ?? null).toBeNull();
    }
  });
});
