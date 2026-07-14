import { db, inventionsTable, projectsTable } from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

const objectStorageService = new ObjectStorageService();

async function putBuffer(buffer: Buffer, contentType: string): Promise<string> {
  const uploadUrl = await objectStorageService.getObjectEntityUploadURL();
  await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: buffer,
  });
  return objectStorageService.normalizeObjectEntityPath(uploadUrl);
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const escape = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escape(row[h])).join(","));
  }
  return lines.join("\n");
}

export function toMarkdownTable(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "_No records._\n";
  const headers = Object.keys(rows[0]);
  const lines = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) {
    lines.push(`| ${headers.map((h) => String(row[h] ?? "")).join(" | ")} |`);
  }
  return lines.join("\n");
}

/**
 * Generates a real export file (CSV/JSON/MD) and uploads it to object
 * storage, returning the objectPath to store on the Export row. DOCX is not
 * implemented in Phase 1 — callers should surface a clear "not yet
 * available" error rather than silently degrading.
 */
export async function generateExport(params: {
  exportType: "csv" | "json" | "md" | "docx";
  scope: "invention_registry" | "project_audit" | "evidence_bundle";
  scopeId?: string | null;
}): Promise<string> {
  if (params.exportType === "docx") {
    throw new Error(
      "DOCX export is not yet implemented. Use CSV, JSON, or MD in the meantime.",
    );
  }

  let rows: Record<string, unknown>[] = [];

  if (params.scope === "invention_registry") {
    rows = await db.select().from(inventionsTable);
  } else if (params.scope === "project_audit") {
    if (!params.scopeId) throw new Error("scopeId is required for project_audit exports");
    const [project] = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, params.scopeId));
    if (!project) throw new Error("Project not found");
    rows = [project as unknown as Record<string, unknown>];
  } else {
    throw new Error(`Unsupported export scope: ${params.scope}`);
  }

  let buffer: Buffer;
  let contentType: string;
  if (params.exportType === "csv") {
    buffer = Buffer.from(toCsv(rows), "utf-8");
    contentType = "text/csv";
  } else if (params.exportType === "json") {
    buffer = Buffer.from(JSON.stringify(rows, null, 2), "utf-8");
    contentType = "application/json";
  } else {
    buffer = Buffer.from(
      `# Export: ${params.scope}\n\n${toMarkdownTable(rows)}\n`,
      "utf-8",
    );
    contentType = "text/markdown";
  }

  return putBuffer(buffer, contentType);
}
