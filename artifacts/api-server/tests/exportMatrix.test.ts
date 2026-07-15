import { describe, expect, it } from "vitest";
import { db, projectsTable, sourcesTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for Task 65 ("Catch export-format regressions before
// they reach founders silently"). The export center UI
// (artifacts/inventor-os/src/pages/exports.tsx) advertises every
// combination of scope (invention_registry / project_audit /
// evidence_bundle) x format (csv / json / md / docx) as available. Nothing
// previously verified that each advertised cell of that matrix actually
// works end-to-end through POST /api/exports -- which is exactly how the
// evidence_bundle CSV/JSON/MD gap slipped through silently (DOCX was wired
// up, the other three formats were not). This test drives every cell of
// the matrix through the real HTTP endpoint and fails loudly on any
// "Unsupported export scope"/"not yet implemented"-style regression.

const SCOPES = ["invention_registry", "project_audit", "evidence_bundle"] as const;
const FORMATS = ["csv", "json", "md", "docx"] as const;

describe("export center: full scope x format matrix", () => {
  it("every advertised scope/format combination completes without error", async () => {
    // A real project is required for project_audit scope exports.
    const [source] = await db
      .insert(sourcesTable)
      .values({
        id: newId("src"),
        uploadedBy: "test_founder",
        origin: "upload",
        filename: "matrix.zip",
        mimeType: "application/zip",
        sizeBytes: 10,
        sha256: "3".repeat(64),
        objectPath: "/objects/uploads/does-not-exist-export-matrix-test",
        sourceType: "zip",
      })
      .returning();
    const [project] = await db
      .insert(projectsTable)
      .values({ id: newId("proj"), sourceId: source.id, name: `export-matrix-${source.id}` })
      .returning();

    const scopeIdFor = (scope: (typeof SCOPES)[number]) =>
      scope === "project_audit" ? project.id : undefined;

    const failures: string[] = [];

    for (const scope of SCOPES) {
      for (const exportType of FORMATS) {
        const body: Record<string, unknown> = { exportType, scope };
        const scopeId = scopeIdFor(scope);
        if (scopeId) body.scopeId = scopeId;

        const res = await as(app, "test_founder").post("/api/exports").send(body);

        const ok =
          res.status === 201 &&
          res.body.status === "completed" &&
          !res.body.error &&
          typeof res.body.objectPath === "string" &&
          res.body.objectPath.length > 0;

        if (!ok) {
          failures.push(
            `${scope}/${exportType}: status=${res.status} exportStatus=${res.body?.status} error=${res.body?.error}`,
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });
});
