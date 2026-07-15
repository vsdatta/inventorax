import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, inventionsTable, projectsTable, sourcesTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for Task 61 ("Fix the broken DOCX option in the
// general export center"). Previously POST /exports with
// exportType: "docx" always threw "DOCX export is not yet implemented",
// regardless of scope. It now reuses docxGenerators.ts, mapping each
// generic export scope onto the DOCX report type that covers the same
// data (invention_registry -> invention_disclosure,
// project_audit -> forensic_report, evidence_bundle -> evidence_report).

describe("generic export center: DOCX option", () => {
  it("invention_registry scope produces a real completed DOCX export, not the old 'not yet implemented' failure", async () => {
    const res = await as(app, "test_founder")
      .post("/api/exports")
      .send({ exportType: "docx", scope: "invention_registry" });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("completed");
    expect(res.body.error).toBeFalsy();
    expect(typeof res.body.objectPath).toBe("string");
    expect(res.body.objectPath.length).toBeGreaterThan(0);
  });

  it("project_audit scope maps to the forensic report and completes", async () => {
    const source = await db
      .insert(sourcesTable)
      .values({
        id: newId("src"),
        uploadedBy: "test_founder",
        origin: "upload",
        filename: "proj.zip",
        mimeType: "application/zip",
        sizeBytes: 10,
        sha256: "2".repeat(64),
        objectPath: "/objects/uploads/does-not-exist-docx-test",
        sourceType: "zip",
      })
      .returning();
    const [project] = await db
      .insert(projectsTable)
      .values({ id: newId("proj"), sourceId: source[0].id, name: `docx-test-${source[0].id}` })
      .returning();

    const res = await as(app, "test_founder")
      .post("/api/exports")
      .send({ exportType: "docx", scope: "project_audit", scopeId: project.id });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("completed");
    expect(typeof res.body.objectPath).toBe("string");
  });

  it("evidence_bundle scope maps to the evidence report and completes", async () => {
    const res = await as(app, "test_founder")
      .post("/api/exports")
      .send({ exportType: "docx", scope: "evidence_bundle" });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("completed");
    expect(typeof res.body.objectPath).toBe("string");
  });
});
