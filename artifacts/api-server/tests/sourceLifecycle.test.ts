import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, sourcesTable, projectsTable } from "@workspace/db";
import { runProjectAudit } from "../src/lib/projectAudit";
import { newId } from "../src/lib/ids";
import { uploadTestObject, as } from "./helpers";
import app from "../src/app";

// Regression coverage for the source lifecycle expansion: a ZIP-driven
// project audit should mirror its real pipeline progress onto the
// associated source's own status (instead of leaving it stuck at a generic
// "processing"/"processed" value for the whole run), reach a genuine
// terminal outcome, and never resurrect a manually archived source.

async function createZipSource(
  zipBuffer: Buffer,
  opts: { filename?: string; retentionMode?: "ephemeral" | "retained" } = {},
) {
  const objectPath = await uploadTestObject(zipBuffer, "application/zip");
  const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename: opts.filename ?? "upload.zip",
      mimeType: "application/zip",
      sizeBytes: zipBuffer.length,
      sha256,
      objectPath,
      sourceType: "zip",
      retentionMode: opts.retentionMode ?? "ephemeral",
    })
    .returning();
  return source;
}

async function createProjectFor(source: { id: string; retentionMode: string }) {
  const id = newId("proj");
  const [project] = await db
    .insert(projectsTable)
    .values({
      id,
      sourceId: source.id,
      name: `test-${source.id}`,
      rootProjectId: id,
      retentionMode: source.retentionMode,
    })
    .returning();
  return project;
}

async function getSource(id: string) {
  const [source] = await db.select().from(sourcesTable).where(eq(sourcesTable.id, id));
  return source;
}

describe("source lifecycle mirrors the real audit pipeline", () => {
  it("ends at 'processed' (not stuck at an earlier phase) after a successful audit", async () => {
    const zip = new AdmZip();
    zip.addFile("README.md", Buffer.from("# hi\n"));
    zip.addFile("src/index.ts", Buffer.from("export function run() {}\n"));
    const source = await createZipSource(zip.toBuffer(), { filename: "lifecycle-ok.zip" });
    const project = await createProjectFor(source);
    await runProjectAudit(project.id);

    const [refreshedProject] = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, project.id));
    expect(refreshedProject.status).toBe("completed");

    const refreshedSource = await getSource(source.id);
    expect(refreshedSource.status).toBe("processed");
  });

  it("marks the source 'failed' (not left at an in-progress phase) when the audit fails", async () => {
    const corrupt = Buffer.from("this is not a zip file at all");
    const source = await createZipSource(corrupt, { filename: "lifecycle-corrupt.zip" });
    const project = await createProjectFor(source);
    await runProjectAudit(project.id);

    const [refreshedProject] = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, project.id));
    expect(refreshedProject.status).toBe("failed");

    const refreshedSource = await getSource(source.id);
    expect(refreshedSource.status).toBe("failed");
  });

  it("archiving a source is reachable via the API and round-trips through GET /sources/:id", async () => {
    const zip = new AdmZip();
    zip.addFile("README.md", Buffer.from("# archive me\n"));
    const source = await createZipSource(zip.toBuffer(), { filename: "lifecycle-archive.zip" });

    const res = await as(app, "test_contributor").post(`/api/sources/${source.id}/archive`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("archived");

    const getRes = await as(app, "test_contributor").get(`/api/sources/${source.id}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.status).toBe("archived");
  });

  it("a completed audit never overwrites a manually archived source", async () => {
    const zip = new AdmZip();
    zip.addFile("README.md", Buffer.from("# stay archived\n"));
    const source = await createZipSource(zip.toBuffer(), { filename: "lifecycle-stay-archived.zip" });

    const archiveRes = await as(app, "test_contributor").post(`/api/sources/${source.id}/archive`);
    expect(archiveRes.status).toBe(200);

    const project = await createProjectFor(source);
    await runProjectAudit(project.id);

    const refreshedSource = await getSource(source.id);
    expect(refreshedSource.status).toBe("archived");
  });

  it("returns 404 archiving a source that does not exist", async () => {
    const res = await as(app, "test_contributor").post(`/api/sources/${newId("src")}/archive`);
    expect(res.status).toBe(404);
  });
});
