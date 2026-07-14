import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { runProjectAudit } from "../src/lib/projectAudit";
import { uploadTestObject } from "./helpers";
import { createHash } from "node:crypto";

// Regression coverage for the default ingestion exclude-list: common
// non-source noise (node_modules, vendor, build output, coverage, caches,
// .git, lockfiles) must be dropped from the inventory/fileCount by default,
// with the omission visible via excludedFileSummary rather than silent — and
// a founder must be able to opt a specific run out of the default via
// includeExcludedPaths.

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

function buildMixedZip(): Buffer {
  const zip = new AdmZip();
  // Real source files.
  zip.addFile("src/index.ts", Buffer.from("export const app = 1;\n"));
  zip.addFile("src/util.ts", Buffer.from("export const util = 2;\n"));
  // Default-exclude-list matches, spread across categories.
  zip.addFile("node_modules/left-pad/index.js", Buffer.from("module.exports = () => {};\n"));
  zip.addFile("node_modules/left-pad/package.json", Buffer.from("{}"));
  zip.addFile("vendor/some-lib/lib.php", Buffer.from("<?php\n"));
  zip.addFile("dist/bundle.js", Buffer.from("console.log(1);\n"));
  zip.addFile("coverage/lcov.info", Buffer.from("TN:\n"));
  zip.addFile(".git/HEAD", Buffer.from("ref: refs/heads/main\n"));
  zip.addFile("pnpm-lock.yaml", Buffer.from("lockfileVersion: 6\n"));
  return zip.toBuffer();
}

describe("Default ingestion exclude-list", () => {
  it("drops node_modules/vendor/build/coverage/.git/lockfiles from the inventory by default", async () => {
    const source = await createZipSource(buildMixedZip(), "mixed-project.zip");
    const projectId = newId("proj");
    await db.insert(projectsTable).values({
      id: projectId,
      sourceId: source.id,
      name: "mixed-project",
      rootProjectId: projectId,
      versionNumber: 1,
      retentionMode: "retained",
    });

    await runProjectAudit(projectId);

    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
    expect(project.status).toBe("completed");
    // Only the two real source files are counted.
    expect(project.fileCount).toBe(2);

    const retained = project.retainedIntelligence as { inventory: Array<{ path: string }> };
    const inventoryPaths = retained.inventory.map((f) => f.path);
    expect(inventoryPaths).toEqual(expect.arrayContaining(["src/index.ts", "src/util.ts"]));
    for (const excludedPath of [
      "node_modules/left-pad/index.js",
      "node_modules/left-pad/package.json",
      "vendor/some-lib/lib.php",
      "dist/bundle.js",
      "coverage/lcov.info",
      ".git/HEAD",
      "pnpm-lock.yaml",
    ]) {
      expect(inventoryPaths).not.toContain(excludedPath);
    }

    // The omission is visible, not silent: counts and categories surfaced.
    const summary = project.excludedFileSummary as Array<{ id: string; label: string; count: number }>;
    const summaryById = new Map(summary.map((s) => [s.id, s.count]));
    expect(summaryById.get("node_modules")).toBe(2);
    expect(summaryById.get("vendor")).toBe(1);
    expect(summaryById.get("build_output")).toBe(1);
    expect(summaryById.get("coverage")).toBe(1);
    expect(summaryById.get("vcs")).toBe(1);
    expect(summaryById.get("lockfiles")).toBe(1);
    expect(summary.reduce((sum, s) => sum + s.count, 0)).toBe(7);
  }, 60_000);

  it("includes excluded paths when a run explicitly opts out via includeExcludedPaths", async () => {
    const source = await createZipSource(buildMixedZip(), "mixed-project-override.zip");
    const projectId = newId("proj");
    await db.insert(projectsTable).values({
      id: projectId,
      sourceId: source.id,
      name: "mixed-project-override",
      rootProjectId: projectId,
      versionNumber: 1,
      retentionMode: "retained",
      includeExcludedPaths: true,
    });

    await runProjectAudit(projectId);

    const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
    expect(project.status).toBe("completed");
    // All 9 files (2 source + 7 normally-excluded) are counted this time.
    expect(project.fileCount).toBe(9);
    expect(project.excludedFileSummary).toEqual([]);

    const retained = project.retainedIntelligence as { inventory: Array<{ path: string }> };
    const inventoryPaths = retained.inventory.map((f) => f.path);
    expect(inventoryPaths).toContain("node_modules/left-pad/index.js");
    expect(inventoryPaths).toContain(".git/HEAD");
  }, 60_000);
});
