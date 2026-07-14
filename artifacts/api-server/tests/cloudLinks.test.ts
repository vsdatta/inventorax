import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db, sourcesTable } from "@workspace/db";
import { previewCloudLink } from "../src/lib/cloudLinks";
import * as googleDrive from "../src/lib/googleDrive";
import { as } from "./helpers";
import app from "../src/app";

// Coverage for cloud folder / repository link ingestion: dry-run preview,
// scope-escalation disclosure/gating for Drive folders, GitHub public-repo
// import, and hash-based duplicate/update detection.

describe("previewCloudLink classification", () => {
  it("recognizes a public GitHub repo and reports it importable with a dry-run file list", async () => {
    const preview = await previewCloudLink("https://github.com/octocat/Hello-World");
    expect(preview.linkType).toBe("github_repo");
    expect(preview.recognized).toBe(true);
    expect(preview.canImport).toBe(true);
    expect(preview.github?.owner).toBe("octocat");
    expect(preview.github?.repo).toBe("Hello-World");
    expect(preview.dryRun).toBeTruthy();
  }, 20_000);

  it("flags an unrecognized link with guidance and blocks import", async () => {
    const preview = await previewCloudLink("https://example.com/not-a-real-thing");
    expect(preview.linkType).toBe("unrecognized");
    expect(preview.recognized).toBe(false);
    expect(preview.canImport).toBe(false);
    expect(preview.guidance).toBeTruthy();
  });

  it("recognizes a Replit project link as not automatically importable", async () => {
    const preview = await previewCloudLink("https://replit.com/@someone/some-project");
    expect(preview.linkType).toBe("replit_export");
    expect(preview.recognized).toBe(true);
    expect(preview.canImport).toBe(false);
    expect(preview.guidance).toMatch(/download as zip/i);
  });

  it("surfaces a full scope-escalation disclosure for a Drive folder with no visible children", async () => {
    const preview = await previewCloudLink(
      "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz123456",
    );
    expect(preview.linkType).toBe("drive_folder");
    expect(preview.canImport).toBe(false);
    expect(preview.scopeEscalation).toBeTruthy();
    expect(preview.scopeEscalation?.currentPermission).toMatch(/drive\.file/i);
    expect(preview.scopeEscalation?.requiredPermission).toMatch(/drive\.readonly/i);
    expect(preview.scopeEscalation?.revokeInstructions).toMatch(/google/i);
  });
});

describe("POST /api/cloud-links/import", () => {
  it("imports a public GitHub repo end to end, then treats a re-import as a duplicate/update", async () => {
    // The dev DB is shared across test runs, so this exact repo/ref may
    // already have been ingested by an earlier run — that's fine, it's the
    // same dedup behavior under test either way. Assert the invariant that
    // matters: the *second* call within this test must recognize the first
    // call's result as a duplicate of itself, never create a second row for
    // the same content hash, and always tag GitHub provenance correctly.
    const first = await as(app, "test_contributor")
      .post("/api/cloud-links/import")
      .send({ url: "https://github.com/octocat/Hello-World" });

    expect(first.status).toBe(201);
    expect(first.body.source.origin).toBe("github");
    expect(first.body.source.sourceType).toBe("zip");
    expect(first.body.source.originMetadata?.owner).toBe("octocat");
    expect(first.body.source.originMetadata?.repo).toBe("Hello-World");

    const [row] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, first.body.source.id));
    expect(row).toBeTruthy();

    const second = await as(app, "test_contributor")
      .post("/api/cloud-links/import")
      .send({ url: "https://github.com/octocat/Hello-World" });

    expect(second.status).toBe(201);
    expect(second.body.isDuplicate).toBe(true);
    expect(second.body.source.id).toBe(first.body.source.id);

    const sameHashRows = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.sha256, row.sha256));
    expect(sameHashRows.length).toBe(1);
  }, 30_000);

  it("rejects an unrecognized link with a 400 instead of a false success", async () => {
    const res = await as(app, "test_contributor")
      .post("/api/cloud-links/import")
      .send({ url: "https://example.com/not-a-real-thing" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
  });

  it("blocks a Drive folder import behind scope-escalation approval, and never fakes success even once approved", async () => {
    const url = "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz123456";

    const withoutApproval = await as(app, "test_contributor")
      .post("/api/cloud-links/import")
      .send({ url });
    expect(withoutApproval.status).toBe(403);
    expect(withoutApproval.body.error).toBe("scope_escalation_required");
    expect(withoutApproval.body.scopeEscalation.requiredPermission).toMatch(/drive\.readonly/i);

    const withApproval = await as(app, "test_contributor")
      .post("/api/cloud-links/import")
      .send({ url, confirmScopeEscalation: true });
    expect(withApproval.status).toBe(400);
    expect(withApproval.body.error).toMatch(/cannot request a broader/i);
  });

  it("imports a Drive folder's currently-visible children directly, without a scope-escalation prompt, when files are visible", async () => {
    const spy = spyOnListDriveFolderChildren([
      {
        id: "drivefile1",
        name: "shared-doc.txt",
        mimeType: "text/plain",
        size: "11",
        webViewLink: null,
        md5Checksum: null,
        modifiedTime: null,
      },
    ]);
    const spyDownload = spyOnDownloadDriveFile(Buffer.from("hello docs"));

    try {
      const res = await as(app, "test_contributor")
        .post("/api/cloud-links/import")
        .send({ url: "https://drive.google.com/drive/folders/1VisibleFolderIdxxxxxxxxxxxxxx" });

      expect(res.status).toBe(201);
      expect(res.body.source.origin).toBe("google_drive");
      expect(res.body.message).toMatch(/imported 1 file/i);
    } finally {
      spy.mockRestore();
      spyDownload.mockRestore();
    }
  });
});

function spyOnListDriveFolderChildren(children: unknown[]) {
  return vi
    .spyOn(googleDrive, "listDriveFolderChildren")
    .mockResolvedValue(children as Awaited<ReturnType<typeof googleDrive.listDriveFolderChildren>>);
}
function spyOnDownloadDriveFile(bytes: Buffer) {
  return vi.spyOn(googleDrive, "downloadDriveFile").mockResolvedValue(bytes);
}
