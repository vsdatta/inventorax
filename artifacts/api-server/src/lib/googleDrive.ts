import { ReplitConnectors } from "@replit/connectors-sdk";

// Google Drive is treated as an external evidence corpus (per the InventraX
// knowledge-graph rule), but the connected OAuth grant only carries the
// `drive.file` scope — it exposes files the user has explicitly opened or
// shared with this app, never an arbitrary recursive scan of every folder in
// their Drive. Recursive folder sync of the user's whole Drive would require
// a broader scope (drive.readonly/drive) that this connection does not have,
// so "canonical corpus" here means "files granted to InventraX", not "all of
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
