import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable } from "@workspace/db";
import { runProjectAudit } from "../src/lib/projectAudit";
import { newId } from "../src/lib/ids";
import { uploadTestObject } from "./helpers";

// Regression coverage for "Analyze Changes Only" partial reprocessing: when
// re-running a project against an archive where only some files changed,
// unchanged files must be recognized from cheap ZIP metadata (crc32) alone
// and reused verbatim (no re-fetch/re-hash), while changed files are
// reprocessed normally, and the two results are merged into one coherent
// project state.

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

async function insertProject(params: {
  sourceId: string;
  name: string;
  rootProjectId?: string;
  versionNumber?: number;
  previousVersionId?: string;
  analysisMode?: "full_rebuild" | "changes_only" | "re_evaluate";
}) {
  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({
      id,
      sourceId: params.sourceId,
      name: params.name,
      rootProjectId: params.rootProjectId ?? id,
      versionNumber: params.versionNumber ?? 1,
      previousVersionId: params.previousVersionId,
      analysisMode: params.analysisMode,
      retentionMode: "retained",
    })
    .returning();
  return project;
}

async function getProject(id: string) {
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, id));
  return project;
}

describe("Analyze Changes Only: partial reprocessing", () => {
  it("reprocesses only the changed file and reuses the unchanged file's prior results", async () => {
    // Two full audit-pipeline runs, each potentially calling the AI
    // summarizer, need more than the default test timeout.
    const zipV1 = new AdmZip();
    zipV1.addFile("a.ts", Buffer.from("export const a = 1; // unchanged file\n"));
    zipV1.addFile("b.ts", Buffer.from("export const b = 1; // version one\n"));
    const sourceV1 = await createZipSource(zipV1.toBuffer(), "changes-v1.zip");

    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "changes-only-test" });
    await runProjectAudit(projectV1.id);
    const refreshedV1 = await getProject(projectV1.id);
    expect(refreshedV1.status).toBe("completed");

    const retainedV1 = refreshedV1.retainedIntelligence as {
      inventory: Array<{ path: string; sha256?: string; unchanged?: boolean }>;
      textSamples: Array<{ file: string; text: string }>;
    };
    const aEntryV1 = retainedV1.inventory.find((f) => f.path === "a.ts");
    const bEntryV1 = retainedV1.inventory.find((f) => f.path === "b.ts");
    expect(aEntryV1?.sha256).toBeTruthy();
    expect(bEntryV1?.sha256).toBeTruthy();
    // Nothing to diff against yet on the first run.
    expect(aEntryV1?.unchanged).toBeFalsy();
    expect(bEntryV1?.unchanged).toBeFalsy();

    // Only b.ts's content changes between versions; a.ts is byte-for-byte identical.
    const zipV2 = new AdmZip();
    zipV2.addFile("a.ts", Buffer.from("export const a = 1; // unchanged file\n"));
    zipV2.addFile("b.ts", Buffer.from("export const b = 2; // version two, now different\n"));
    const sourceV2 = await createZipSource(zipV2.toBuffer(), "changes-v2.zip");

    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "changes-only-test",
      rootProjectId: refreshedV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });
    await runProjectAudit(projectV2.id);
    const refreshedV2 = await getProject(projectV2.id);
    expect(refreshedV2.status).toBe("completed");

    const retainedV2 = refreshedV2.retainedIntelligence as {
      inventory: Array<{ path: string; sha256?: string; unchanged?: boolean }>;
      textSamples: Array<{ file: string; text: string }>;
    };
    const aEntryV2 = retainedV2.inventory.find((f) => f.path === "a.ts");
    const bEntryV2 = retainedV2.inventory.find((f) => f.path === "b.ts");

    // Unchanged file: recognized as unchanged and its prior hash/result reused.
    expect(aEntryV2?.unchanged).toBe(true);
    expect(aEntryV2?.sha256).toBe(aEntryV1?.sha256);

    // Changed file: reprocessed, producing a genuinely new hash.
    expect(bEntryV2?.unchanged).toBeFalsy();
    expect(bEntryV2?.sha256).toBeTruthy();
    expect(bEntryV2?.sha256).not.toBe(bEntryV1?.sha256);

    // The merged project state carries forward the unchanged file's prior
    // text sample verbatim, and has a fresh sample for the changed file.
    const aSampleV2 = retainedV2.textSamples.find((s) => s.file === "a.ts");
    const bSampleV2 = retainedV2.textSamples.find((s) => s.file === "b.ts");
    expect(aSampleV2?.text).toBe(retainedV1.textSamples.find((s) => s.file === "a.ts")?.text);
    expect(bSampleV2?.text).toContain("version two");
  }, 90_000);
});
