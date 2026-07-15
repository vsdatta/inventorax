import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable, codeSymbolsTable, auditEventsTable } from "@workspace/db";
import { runProjectAudit } from "../src/lib/projectAudit";
import { newId } from "../src/lib/ids";
import { uploadTestObject } from "./helpers";

// Regression coverage for TRUE incremental re-analysis of code symbols: an
// Analyze-Changes-Only run must carry forward unchanged/renamed files'
// symbols verbatim (new row ids, zero AI calls) instead of re-extracting
// the whole project, and must retire a removed file's symbols rather than
// carrying them forward. These tests seed synthetic symbol rows directly so
// the assertions are deterministic and independent of what a real LLM call
// happens to extract from trivial fixture content.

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

async function seedSymbol(projectId: string, filePath: string, name: string) {
  const [row] = await db
    .insert(codeSymbolsTable)
    .values({
      id: newId("sym"),
      projectId,
      filePath,
      symbolType: "function",
      name,
      description: `synthetic symbol for ${filePath}`,
      excerpt: `// ${name}`,
    })
    .returning();
  return row;
}

async function getChangeEvent(projectId: string) {
  const [event] = await db
    .select()
    .from(auditEventsTable)
    .where(
      and(
        eq(auditEventsTable.entityType, "project"),
        eq(auditEventsTable.entityId, projectId),
        eq(auditEventsTable.action, "source_change_detected"),
      ),
    );
  return event;
}

describe("Incremental code-symbol re-analysis", () => {
  it("carries forward an unchanged file's symbol and retires a removed file's symbol", async () => {
    const zipV1 = new AdmZip();
    zipV1.addFile("stable.ts", Buffer.from("export const stable = 1;\n"));
    zipV1.addFile("doomed.ts", Buffer.from("export const doomed = 1;\n"));
    const sourceV1 = await createZipSource(zipV1.toBuffer(), "symbol-carry-v1.zip");
    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "symbol-carry-test" });
    await runProjectAudit(projectV1.id);
    expect((await getProject(projectV1.id)).status).toBe("completed");

    // Seed deterministic symbols regardless of what the real extraction run found.
    await seedSymbol(projectV1.id, "stable.ts", "StableThing");
    await seedSymbol(projectV1.id, "doomed.ts", "DoomedThing");

    const zipV2 = new AdmZip();
    zipV2.addFile("stable.ts", Buffer.from("export const stable = 1;\n")); // unchanged
    // doomed.ts removed entirely
    const sourceV2 = await createZipSource(zipV2.toBuffer(), "symbol-carry-v2.zip");
    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "symbol-carry-test",
      rootProjectId: projectV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });
    await runProjectAudit(projectV2.id);
    expect((await getProject(projectV2.id)).status).toBe("completed");

    const v2Symbols = await db
      .select()
      .from(codeSymbolsTable)
      .where(eq(codeSymbolsTable.projectId, projectV2.id));

    const stableSymbol = v2Symbols.find((s) => s.name === "StableThing");
    expect(stableSymbol).toBeTruthy();
    expect(stableSymbol?.filePath).toBe("stable.ts");
    expect(stableSymbol?.description).toBe("synthetic symbol for stable.ts");
    // Carried forward under a fresh row id — never the same row reused across versions.
    const v1StableRow = (
      await db.select().from(codeSymbolsTable).where(eq(codeSymbolsTable.projectId, projectV1.id))
    ).find((s) => s.name === "StableThing");
    expect(stableSymbol?.id).not.toBe(v1StableRow?.id);

    // Removed file's symbol must not be carried forward (retired).
    expect(v2Symbols.find((s) => s.name === "DoomedThing")).toBeUndefined();

    const changeEvent = await getChangeEvent(projectV2.id);
    const stats = (changeEvent.metadata as { codeIntelStats?: { filesReparsed: number } }).codeIntelStats;
    expect(stats).toBeTruthy();
    // Only the (nonexistent) changed file set was sent to the extractor — nothing changed.
    expect(stats?.filesReparsed).toBe(0);
  }, 90_000);

  it("preserves a renamed file's symbol under its new path without duplicating it", async () => {
    const zipV1 = new AdmZip();
    zipV1.addFile("old-path.ts", Buffer.from("export const moved = 1;\n"));
    const sourceV1 = await createZipSource(zipV1.toBuffer(), "symbol-rename-v1.zip");
    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "symbol-rename-test" });
    await runProjectAudit(projectV1.id);
    await seedSymbol(projectV1.id, "old-path.ts", "MovedThing");

    const zipV2 = new AdmZip();
    zipV2.addFile("new-path.ts", Buffer.from("export const moved = 1;\n")); // same content, new path
    const sourceV2 = await createZipSource(zipV2.toBuffer(), "symbol-rename-v2.zip");
    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "symbol-rename-test",
      rootProjectId: projectV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });
    await runProjectAudit(projectV2.id);
    expect((await getProject(projectV2.id)).status).toBe("completed");

    const v2Symbols = await db
      .select()
      .from(codeSymbolsTable)
      .where(eq(codeSymbolsTable.projectId, projectV2.id));
    const movedSymbols = v2Symbols.filter((s) => s.name === "MovedThing");
    expect(movedSymbols).toHaveLength(1);
    expect(movedSymbols[0].filePath).toBe("new-path.ts");
  }, 90_000);

  it("avoids every AI call for symbols/architecture when the re-synced source is byte-identical", async () => {
    const zip = new AdmZip();
    zip.addFile("only.ts", Buffer.from("export const only = 1;\n"));
    const sourceV1 = await createZipSource(zip.toBuffer(), "no-change-symbols-v1.zip");
    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "no-change-symbols-test" });
    await runProjectAudit(projectV1.id);

    const sourceV2 = await createZipSource(zip.toBuffer(), "no-change-symbols-v2.zip");
    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "no-change-symbols-test",
      rootProjectId: projectV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });
    await runProjectAudit(projectV2.id);
    expect((await getProject(projectV2.id)).status).toBe("completed");

    const changeEvent = await getChangeEvent(projectV2.id);
    const stats = (
      changeEvent.metadata as { codeIntelStats?: { filesReparsed: number; aiCallsAvoided: boolean } }
    ).codeIntelStats;
    expect(stats?.filesReparsed).toBe(0);
    expect(stats?.aiCallsAvoided).toBe(true);
  }, 90_000);
});
