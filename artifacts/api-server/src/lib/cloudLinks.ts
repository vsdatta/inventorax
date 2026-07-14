import { createHash } from "node:crypto";
import { db, sourcesTable, extractionJobsTable, type Source } from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { runExtractionJob } from "./extraction";
import { findExistingSourceBySha256 } from "./sourceDedup";
import { ObjectStorageService } from "./objectStorage";
import {
  getDriveFileMetadata,
  downloadDriveFile,
  listDriveFolderChildren,
  extractDriveIdFromUrl,
} from "./googleDrive";
import {
  parseGithubUrl,
  fetchGithubRepoMetadata,
  fetchGithubTree,
  downloadGithubRepoZip,
} from "./github";

const storageService = new ObjectStorageService();

export type CloudLinkType =
  | "drive_file"
  | "drive_folder"
  | "github_repo"
  | "replit_export"
  | "unrecognized";

export interface ScopeEscalationInfo {
  currentPermission: string;
  requiredPermission: string;
  reason: string;
  impact: string;
  privacyImplications: string;
  revokeInstructions: string;
}

export interface CloudLinkAccessibleItem {
  name: string;
  sizeBytes: number | null;
  accessible: boolean;
  reason?: string | null;
}

export interface CloudLinkPreviewResult {
  linkType: CloudLinkType;
  recognized: boolean;
  canImport: boolean;
  guidance?: string | null;
  driveFileId?: string | null;
  driveFolderId?: string | null;
  github?: {
    owner: string;
    repo: string;
    ref: string | null;
    defaultBranch: string;
    private: boolean;
    htmlUrl: string;
  } | null;
  scopeEscalation?: ScopeEscalationInfo | null;
  dryRun?: {
    itemCount: number;
    totalSizeBytes: number | null;
    accessibleItems: CloudLinkAccessibleItem[];
    inaccessibleItems: CloudLinkAccessibleItem[];
  };
  alreadyIngested?: { sourceId: string; filename: string; lastAnalyzedAt: string | null } | null;
}

const DRIVE_SCOPE_ESCALATION: ScopeEscalationInfo = {
  currentPermission: "drive.file (files explicitly opened/shared with this app only)",
  requiredPermission: "drive.readonly (read access to every file in your Drive)",
  reason:
    "Listing an entire folder's contents automatically requires Google's broader drive.readonly scope. " +
    "The current connection can only see files you've individually opened or shared with this app.",
  impact:
    "If granted, InventoraX would be able to read the metadata and contents of every file across your " +
    "whole Google Drive, not just files you've chosen to share — not only the folder you pasted.",
  privacyImplications:
    "This is a significant privacy expansion: any file in your Drive, including ones unrelated to this " +
    "project, would become readable by this app. It is not reversible from inside InventoraX — you must " +
    "revoke it from Google's own account settings.",
  revokeInstructions:
    "You can revoke access anytime at https://myaccount.google.com/permissions by removing InventoraX.",
};

function isDriveIndicator(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return /(^|\.)google\.com$/i.test(parsed.hostname) && parsed.hostname.includes("drive");
  } catch {
    return false;
  }
}

function isReplitUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return /(^|\.)replit\.(com|dev|app)$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

/** Classifies a pasted link and builds the dry-run preview shown before any
 * import happens. Never mutates anything. */
export async function previewCloudLink(url: string): Promise<CloudLinkPreviewResult> {
  const trimmed = url.trim();
  if (!trimmed) {
    return { linkType: "unrecognized", recognized: false, canImport: false, guidance: "Paste a link first." };
  }

  // --- GitHub / git repository ---
  const githubParsed = parseGithubUrl(trimmed);
  if (githubParsed) {
    const { owner, repo, ref } = githubParsed;
    let meta;
    try {
      meta = await fetchGithubRepoMetadata(owner, repo);
    } catch (error) {
      return {
        linkType: "github_repo",
        recognized: true,
        canImport: false,
        guidance: error instanceof Error ? error.message : "GitHub repository not accessible.",
      };
    }
    const effectiveRef = ref ?? meta.defaultBranch;

    let treeResult: { entries: { path: string; size?: number }[]; truncated: boolean } | null = null;
    try {
      treeResult = await fetchGithubTree(owner, repo, effectiveRef);
    } catch {
      treeResult = null; // Preview still useful without a file list.
    }

    const accessibleItems: CloudLinkAccessibleItem[] = (treeResult?.entries ?? [])
      .slice(0, 50)
      .map((e) => ({ name: e.path, sizeBytes: e.size ?? null, accessible: true }));
    const totalSizeBytes = treeResult
      ? treeResult.entries.reduce((sum, e) => sum + (e.size ?? 0), 0)
      : meta.sizeKb * 1024;

    return {
      linkType: "github_repo",
      recognized: true,
      canImport: true,
      github: {
        owner,
        repo,
        ref: ref ?? null,
        defaultBranch: meta.defaultBranch,
        private: meta.private,
        htmlUrl: meta.htmlUrl,
      },
      dryRun: {
        itemCount: treeResult?.entries.length ?? 0,
        totalSizeBytes,
        accessibleItems,
        inaccessibleItems: [],
      },
      guidance: treeResult?.truncated
        ? "This repository is very large — the file list below is partial, but the full archive will still be imported."
        : null,
    };
  }

  // --- Google Drive file/folder ---
  const driveId = extractDriveIdFromUrl(trimmed);
  if (driveId) {
    if (driveId.kind === "file") {
      try {
        const metadata = await getDriveFileMetadata(driveId.id);
        return {
          linkType: "drive_file",
          recognized: true,
          canImport: true,
          driveFileId: driveId.id,
          dryRun: {
            itemCount: 1,
            totalSizeBytes: metadata.size ? Number(metadata.size) : null,
            accessibleItems: [
              { name: metadata.name, sizeBytes: metadata.size ? Number(metadata.size) : null, accessible: true },
            ],
            inaccessibleItems: [],
          },
        };
      } catch (error) {
        return {
          linkType: "drive_file",
          recognized: true,
          canImport: false,
          driveFileId: driveId.id,
          guidance:
            "This file isn't accessible under the current drive.file grant. Open it with InventoraX from " +
            "Google Drive's \"Open with\" menu to share it, then paste the link again.",
        };
      }
    }

    // Folder link — attempt a listing; under drive.file scope this almost
    // always comes back empty/forbidden, which is the scope-escalation case.
    let children: Awaited<ReturnType<typeof listDriveFolderChildren>>;
    try {
      children = await listDriveFolderChildren(driveId.id);
    } catch {
      children = [];
    }

    if (children.length === 0) {
      return {
        linkType: "drive_folder",
        recognized: true,
        canImport: false,
        driveFolderId: driveId.id,
        scopeEscalation: DRIVE_SCOPE_ESCALATION,
        dryRun: { itemCount: 0, totalSizeBytes: null, accessibleItems: [], inaccessibleItems: [] },
        guidance:
          "No files in this folder are visible under the current permission. Approve the scope upgrade below, " +
          "or open individual files with InventoraX from Drive instead.",
      };
    }

    return {
      linkType: "drive_folder",
      recognized: true,
      canImport: true,
      driveFolderId: driveId.id,
      dryRun: {
        itemCount: children.length,
        totalSizeBytes: children.reduce((sum, f) => sum + (f.size ? Number(f.size) : 0), 0),
        accessibleItems: children.map((f) => ({
          name: f.name,
          sizeBytes: f.size ? Number(f.size) : null,
          accessible: true,
        })),
        inaccessibleItems: [],
      },
      guidance:
        "These items are visible because they were already individually shared with this app — the folder " +
        "itself was not browsed beyond that.",
    };
  }

  // --- Replit project link (no programmatic export endpoint exists) ---
  if (isReplitUrl(trimmed)) {
    return {
      linkType: "replit_export",
      recognized: true,
      canImport: false,
      guidance:
        "Replit doesn't offer a link that can be fetched automatically. Open the project, use the file tree's " +
        '"Download as zip" option, then upload that zip file here instead.',
    };
  }

  return {
    linkType: "unrecognized",
    recognized: false,
    canImport: false,
    guidance: "This doesn't look like a Google Drive, GitHub, or Replit link.",
  };
}

export interface CloudLinkImportOutcome {
  source: Source;
  isDuplicate: boolean;
  isUpdate: boolean;
  message?: string | null;
}

class ScopeEscalationRequiredError extends Error {
  constructor(public info: ScopeEscalationInfo) {
    super("Scope escalation approval required");
  }
}
class LinkNotImportableError extends Error {}

async function persistBytesAsSource(params: {
  userId: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
  sourceType: string;
  origin: string;
  originMetadata: Record<string, unknown> | null;
  driveMetadata?: Record<string, unknown> | null;
}): Promise<CloudLinkImportOutcome> {
  const sha256 = createHash("sha256").update(params.bytes).digest("hex");

  const existing = await findExistingSourceBySha256(sha256);
  if (existing && !existing.rawDeletedAt) {
    return {
      source: existing,
      isDuplicate: true,
      isUpdate: true,
      message: `This content matches an already-ingested source ("${existing.filename}"). Treating it as an update — no duplicate was created.`,
    };
  }

  const uploadURL = await storageService.getObjectEntityUploadURL();
  const putResponse = await fetch(uploadURL, {
    method: "PUT",
    headers: { "Content-Type": params.mimeType },
    body: params.bytes,
  });
  if (!putResponse.ok) {
    throw new Error("Failed to persist imported file to object storage");
  }
  const objectPath = storageService.normalizeObjectEntityPath(new URL(uploadURL).pathname);

  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: params.userId,
      filename: params.filename,
      mimeType: params.mimeType,
      sizeBytes: params.bytes.byteLength,
      sha256,
      objectPath,
      sourceType: params.sourceType,
      origin: params.origin,
      driveMetadata: params.driveMetadata ?? null,
      originMetadata: params.originMetadata,
    })
    .returning();

  await recordAuditEvent({
    actorUserId: params.userId,
    action: "cloud_link.imported",
    entityType: "source",
    entityId: source.id,
    metadata: { origin: params.origin, filename: params.filename },
  });

  const [job] = await db
    .insert(extractionJobsTable)
    .values({ id: newId("job"), sourceId: source.id })
    .returning();
  void runExtractionJob(job.id).catch(() => {
    // Failures are captured on the job row; nothing further to do here.
  });

  return { source, isDuplicate: false, isUpdate: false };
}

export async function importCloudLink(params: {
  userId: string;
  url: string;
  confirmScopeEscalation?: boolean;
}): Promise<CloudLinkImportOutcome> {
  const { userId, url } = params;
  const trimmed = url.trim();

  const githubParsed = parseGithubUrl(trimmed);
  if (githubParsed) {
    const { owner, repo, ref } = githubParsed;
    const meta = await fetchGithubRepoMetadata(owner, repo);
    const effectiveRef = ref ?? meta.defaultBranch;
    const commitSha = effectiveRef;

    const bytes = await downloadGithubRepoZip(owner, repo, effectiveRef);
    return persistBytesAsSource({
      userId,
      filename: `${owner}-${repo}-${effectiveRef}.zip`,
      mimeType: "application/zip",
      bytes,
      sourceType: "zip",
      origin: "github",
      originMetadata: {
        provider: "github",
        owner,
        repo,
        ref: effectiveRef,
        commitSha,
        htmlUrl: meta.htmlUrl,
        fetchedAt: new Date().toISOString(),
      },
    });
  }

  const driveId = extractDriveIdFromUrl(trimmed);
  if (driveId?.kind === "file") {
    const metadata = await getDriveFileMetadata(driveId.id);
    const bytes = await downloadDriveFile(driveId.id);
    return persistBytesAsSource({
      userId,
      filename: metadata.name,
      mimeType: metadata.mimeType || "application/octet-stream",
      bytes,
      sourceType: sourceTypeFromMimeType(metadata.mimeType || ""),
      origin: "google_drive",
      originMetadata: null,
      driveMetadata: {
        provider: "google_drive",
        fileId: metadata.id,
        webViewLink: metadata.webViewLink ?? null,
        md5Checksum: metadata.md5Checksum ?? null,
        modifiedTime: metadata.modifiedTime ?? null,
        syncedAt: new Date().toISOString(),
      },
    });
  }

  if (driveId?.kind === "folder") {
    let children: Awaited<ReturnType<typeof listDriveFolderChildren>>;
    try {
      children = await listDriveFolderChildren(driveId.id);
    } catch {
      // A listing failure under the current drive.file grant looks the same
      // to the user as an empty listing: nothing is visible, so this is the
      // scope-escalation case, not a generic server error.
      children = [];
    }
    if (children.length === 0) {
      if (!params.confirmScopeEscalation) {
        throw new ScopeEscalationRequiredError(DRIVE_SCOPE_ESCALATION);
      }
      // Even with explicit approval recorded, this deployment has no path to
      // actually request a new Google OAuth scope — approval only unlocks
      // whatever the existing grant already exposes (nothing, in this case).
      throw new LinkNotImportableError(
        "No files in this folder are visible under the current permission, and this app cannot request a " +
          "broader Google Drive scope on its own. Open individual files with InventoraX from Drive instead.",
      );
    }
    // Import every currently-visible child as its own source.
    let lastOutcome: CloudLinkImportOutcome | null = null;
    for (const file of children) {
      const bytes = await downloadDriveFile(file.id);
      lastOutcome = await persistBytesAsSource({
        userId,
        filename: file.name,
        mimeType: file.mimeType || "application/octet-stream",
        bytes,
        sourceType: sourceTypeFromMimeType(file.mimeType || ""),
        origin: "google_drive",
        originMetadata: null,
        driveMetadata: {
          provider: "google_drive",
          fileId: file.id,
          webViewLink: file.webViewLink ?? null,
          md5Checksum: file.md5Checksum ?? null,
          modifiedTime: file.modifiedTime ?? null,
          syncedAt: new Date().toISOString(),
        },
      });
    }
    if (!lastOutcome) throw new LinkNotImportableError("Folder had no importable files.");
    return { ...lastOutcome, message: `Imported ${children.length} file(s) from the folder.` };
  }

  if (isReplitUrl(trimmed)) {
    throw new LinkNotImportableError(
      'Replit project links cannot be fetched automatically. Use "Download as zip" from the project\'s file ' +
        "tree menu, then upload that zip file instead.",
    );
  }

  throw new LinkNotImportableError("This doesn't look like a Google Drive, GitHub, or Replit link.");
}

export { ScopeEscalationRequiredError, LinkNotImportableError };

function sourceTypeFromMimeType(mimeType: string): string {
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.includes("word")) return "docx";
  if (mimeType === "text/csv") return "csv";
  if (mimeType === "text/markdown") return "markdown";
  if (mimeType === "application/json") return "json";
  if (mimeType === "application/zip" || mimeType === "application/x-zip-compressed") return "zip";
  if (mimeType.startsWith("text/")) return "txt";
  return "other";
}
