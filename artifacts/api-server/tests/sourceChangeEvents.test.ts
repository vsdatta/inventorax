import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable, auditEventsTable } from "@workspace/db";
import { runProjectAudit } from "../src/lib/projectAudit";
import { newId } from "../src/lib/ids";
import { uploadTestObject } from "./helpers";

// Regression coverage for the immutable "source_change_detected" audit event
// an Analyze-Changes-Only run records — the change set a founder inspects
// via "View Change Set" on the project detail page. Covers every file-level
// change type the diff must classify (added/modified/removed/renamed),
// confirms an unchanged source produces an empty-but-present change set, and
// confirms the event is never duplicated across resumed/rerun audits.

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

async function getChangeEvents(projectId: string) {
  return db
    .select()
    .from(auditEventsTable)
    .where(
      and(
        eq(auditEventsTable.entityType, "project"),
        eq(auditEventsTable.entityId, projectId),
        eq(auditEventsTable.action, "source_change_detected"),
      ),
    );
}

type ChangeSetMetadata = {
  filesAdded: string[];
  filesModified: string[];
  filesRemoved: string[];
  filesRenamed: Array<{ from: string; to: string }>;
};

describe("Source change events (change set)", () => {
  it("classifies added, modified, removed, and renamed files in one run", async () => {
    const zipV1 = new AdmZip();
    zipV1.addFile("unchanged.ts", Buffer.from("export const x = 1;\n"));
    zipV1.addFile("modified.ts", Buffer.from("export const y = 1;\n"));
    zipV1.addFile("old-name.ts", Buffer.from("export const renamed = true;\n"));
    zipV1.addFile("removed.ts", Buffer.from("export const gone = true;\n"));
    const sourceV1 = await createZipSource(zipV1.toBuffer(), "change-set-v1.zip");
    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "change-set-test" });
    await runProjectAudit(projectV1.id);
    const refreshedV1 = await getProject(projectV1.id);
    expect(refreshedV1.status).toBe("completed");

    // First run has no baseline to diff against — no change event expected.
    expect(await getChangeEvents(projectV1.id)).toHaveLength(0);

    const zipV2 = new AdmZip();
    zipV2.addFile("unchanged.ts", Buffer.from("export const x = 1;\n"));
    zipV2.addFile("modified.ts", Buffer.from("export const y = 2; // changed\n"));
    zipV2.addFile("new-name.ts", Buffer.from("export const renamed = true;\n")); // same content, new path
    zipV2.addFile("added.ts", Buffer.from("export const brandNew = true;\n"));
    const sourceV2 = await createZipSource(zipV2.toBuffer(), "change-set-v2.zip");
    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "change-set-test",
      rootProjectId: refreshedV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });
    await runProjectAudit(projectV2.id);
    const refreshedV2 = await getProject(projectV2.id);
    expect(refreshedV2.status).toBe("completed");

    const events = await getChangeEvents(projectV2.id);
    expect(events).toHaveLength(1);
    const changeSet = events[0].metadata as ChangeSetMetadata;

    expect(changeSet.filesAdded).toEqual(["added.ts"]);
    expect(changeSet.filesModified).toEqual(["modified.ts"]);
    expect(changeSet.filesRemoved).toEqual(["removed.ts"]);
    expect(changeSet.filesRenamed).toEqual([{ from: "old-name.ts", to: "new-name.ts" }]);
  }, 90_000);

  it("records an empty change set when nothing about the source changed", async () => {
    const zip = new AdmZip();
    zip.addFile("stable.ts", Buffer.from("export const stable = 1;\n"));
    const sourceV1 = await createZipSource(zip.toBuffer(), "no-change-v1.zip");
    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "no-change-test" });
    await runProjectAudit(projectV1.id);
    const refreshedV1 = await getProject(projectV1.id);

    // Re-upload byte-identical content as a distinct source row (a founder
    // re-syncing an unchanged folder), then Analyze Changes Only against it.
    const sourceV2 = await createZipSource(zip.toBuffer(), "no-change-v2.zip");
    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "no-change-test",
      rootProjectId: refreshedV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });
    await runProjectAudit(projectV2.id);
    expect((await getProject(projectV2.id)).status).toBe("completed");

    const events = await getChangeEvents(projectV2.id);
    expect(events).toHaveLength(1);
    const changeSet = events[0].metadata as ChangeSetMetadata;
    expect(changeSet.filesAdded).toEqual([]);
    expect(changeSet.filesModified).toEqual([]);
    expect(changeSet.filesRemoved).toEqual([]);
    expect(changeSet.filesRenamed).toEqual([]);
  }, 90_000);

  it("never records a duplicate change event if the audit run is retried", async () => {
    const zipV1 = new AdmZip();
    zipV1.addFile("a.ts", Buffer.from("export const a = 1;\n"));
    const sourceV1 = await createZipSource(zipV1.toBuffer(), "retry-v1.zip");
    const projectV1 = await insertProject({ sourceId: sourceV1.id, name: "retry-test" });
    await runProjectAudit(projectV1.id);
    const refreshedV1 = await getProject(projectV1.id);

    const zipV2 = new AdmZip();
    zipV2.addFile("a.ts", Buffer.from("export const a = 2; // changed\n"));
    const sourceV2 = await createZipSource(zipV2.toBuffer(), "retry-v2.zip");
    const projectV2 = await insertProject({
      sourceId: sourceV2.id,
      name: "retry-test",
      rootProjectId: refreshedV1.rootProjectId ?? projectV1.id,
      versionNumber: 2,
      previousVersionId: projectV1.id,
      analysisMode: "changes_only",
    });

    // Simulate a retried/rerun audit (e.g. after a crash-and-resume) by
    // invoking the same project id's audit twice in a row.
    await runProjectAudit(projectV2.id);
    await runProjectAudit(projectV2.id);

    const events = await getChangeEvents(projectV2.id);
    expect(events).toHaveLength(1);
  }, 120_000);
});
