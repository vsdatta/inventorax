import { ReplitConnectors } from "@replit/connectors-sdk";

// Google Drive is treated as an external evidence corpus (per the InventoraX
// knowledge-graph rule), but the connected OAuth grant only carries the
// `drive.file` scope — it exposes files the user has explicitly opened or
// shared with this app, never an arbitrary recursive scan of every folder in
// their Drive. Recursive folder sync of the user's whole Drive would require
// a broader scope (drive.readonly/drive) that this connection does not have,
// so "canonical corpus" here means "files granted to InventoraX", not "all of
// Drive". This is disclosed to the user in the UI rather than silently
// under-delivering on the constitution's sync language.
const connectors = new ReplitConnectors();

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string | null;
  modifiedTime?: string | null;
  md5Checksum?: string | null;
  size?: string | null;
}

async function driveProxy(path: string): Promise<Response> {
  const response = await connectors.proxy("google-drive", path);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Google Drive request failed (${response.status}): ${body.slice(0, 500)}`,
    );
  }
  return response;
}

export async function listDriveFiles(): Promise<DriveFileMetadata[]> {
  const fields = "files(id,name,mimeType,webViewLink,modifiedTime,md5Checksum,size)";
  const response = await driveProxy(
    `/drive/v3/files?fields=${encodeURIComponent(fields)}&pageSize=100&orderBy=modifiedTime desc`,
  );
  const data = (await response.json()) as { files?: DriveFileMetadata[] };
  return data.files ?? [];
}

export async function getDriveFileMetadata(
  fileId: string,
): Promise<DriveFileMetadata> {
  const fields = "id,name,mimeType,webViewLink,modifiedTime,md5Checksum,size";
  const response = await driveProxy(
    `/drive/v3/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(fields)}`,
  );
  return (await response.json()) as DriveFileMetadata;
}

export async function downloadDriveFile(fileId: string): Promise<Buffer> {
  const response = await driveProxy(
    `/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
  );
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * Attempts to list the direct children of a Drive folder. Under the
 * connected drive.file scope this only succeeds for folders the user has
 * explicitly shared with this app — an arbitrary folder ID pasted from a
 * link will almost always come back empty or 403, which callers should
 * treat as "requires a broader scope", not as an application error.
 */
export async function listDriveFolderChildren(
  folderId: string,
): Promise<DriveFileMetadata[]> {
  const fields = "files(id,name,mimeType,webViewLink,modifiedTime,md5Checksum,size)";
  const q = `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`;
  const response = await driveProxy(
    `/drive/v3/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(fields)}&pageSize=200`,
  );
  const data = (await response.json()) as { files?: DriveFileMetadata[] };
  return data.files ?? [];
}

/** Extracts a Drive file or folder ID from common share-link shapes:
 * .../file/d/<id>/..., .../folders/<id>..., ...?id=<id> */
export function extractDriveIdFromUrl(
  url: string,
): { kind: "file" | "folder"; id: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (!/(^|\.)google\.com$/i.test(parsed.hostname) || !parsed.hostname.includes("drive")) {
    // Also accept docs.google.com etc. for file links.
    if (!/(^|\.)google\.com$/i.test(parsed.hostname)) return null;
  }

  const folderMatch = parsed.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch) return { kind: "folder", id: folderMatch[1] };

  const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileMatch) return { kind: "file", id: fileMatch[1] };

  const idParam = parsed.searchParams.get("id");
  if (idParam) return { kind: "file", id: idParam };

  const docMatch = parsed.pathname.match(/\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (docMatch) return { kind: "file", id: docMatch[1] };
  const sheetMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (sheetMatch) return { kind: "file", id: sheetMatch[1] };

  return null;
}
