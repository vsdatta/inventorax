import { db, inventionsTable, projectsTable, evidenceItemsTable } from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { eq } from "drizzle-orm";
import { generateDocxReport, isProjectAuditSparse } from "./docxGenerators";
import { getAllRevisionInboxItems, applyRevisionInboxFilters, summarizeRevisionInbox } from "./revisionInbox";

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

/**
 * Escapes a label for safe embedding in a DOT quoted string.
 */
function escapeDotLabel(label: string): string {
  return label.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Escapes a label for safe embedding in a Mermaid node/edge label. Mermaid
 * node text goes inside square brackets, so we strip characters that would
 * otherwise break the diagram syntax rather than trying to escape them.
 */
function sanitizeMermaidLabel(label: string): string {
  return label.replace(/[[\]"|]/g, "").replace(/\n/g, " ").trim();
}

/**
 * Builds a Graphviz DOT diagram grounding each node in a real architecture
 * component and each edge in a real derived shared-file relationship —
 * nothing here is invented, it's a 1:1 re-render of the same data the
 * JSON/CSV/MD exports already contain.
 */
export function toDot(params: {
  title: string;
  nodes: { id: string; label: string; group?: string }[];
  edges: { from: string; to: string; label?: string }[];
}): string {
  const lines: string[] = [
    `digraph "${escapeDotLabel(params.title)}" {`,
    `  rankdir=LR;`,
    `  node [shape=box, style="rounded,filled", fillcolor="#f8fafc", fontname="Helvetica"];`,
  ];
  for (const node of params.nodes) {
    const label = escapeDotLabel(node.group ? `${node.label}\\n(${node.group})` : node.label);
    lines.push(`  "${escapeDotLabel(node.id)}" [label="${label}"];`);
  }
  for (const edge of params.edges) {
    const attrs = edge.label ? ` [label="${escapeDotLabel(edge.label)}"]` : "";
    lines.push(`  "${escapeDotLabel(edge.from)}" -> "${escapeDotLabel(edge.to)}"${attrs} [dir=none];`);
  }
  lines.push("}");
  return lines.join("\n") + "\n";
}

/**
 * Builds a Mermaid flowchart diagram from the same grounded node/edge data
 * as `toDot`, so the two diagram-source exports never drift from each
 * other or from the JSON/CSV/MD exports.
 */
export function toMermaid(params: {
  title: string;
  nodes: { id: string; label: string; group?: string }[];
  edges: { from: string; to: string; label?: string }[];
}): string {
  const idFor = (rawId: string) => `n_${rawId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
  const lines: string[] = [`%% ${sanitizeMermaidLabel(params.title)}`, "flowchart LR"];
  for (const node of params.nodes) {
    const label = sanitizeMermaidLabel(node.group ? `${node.label} (${node.group})` : node.label);
    lines.push(`  ${idFor(node.id)}["${label}"]`);
  }
  for (const edge of params.edges) {
    const label = edge.label ? sanitizeMermaidLabel(edge.label) : "";
    lines.push(label ? `  ${idFor(edge.from)} ---|${label}| ${idFor(edge.to)}` : `  ${idFor(edge.from)} --- ${idFor(edge.to)}`);
  }
  return lines.join("\n") + "\n";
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
 * Maps a generic export scope onto the DOCX report type that covers the
 * same data, so the export center's DOCX option can reuse the existing
 * docxGenerators.ts machinery instead of duplicating it.
 */
const DOCX_SCOPE_REPORT_MAP = {
  invention_registry: "invention_disclosure",
  project_audit: "forensic_report",
  evidence_bundle: "evidence_report",
  revision_inbox_summary: "revision_inbox_summary",
  pending_contribution_revisions: "pending_contribution_revisions",
  pending_publication_revisions: "pending_publication_revisions",
  contradiction_review: "contradiction_review",
  weakened_evidence_report: "weakened_evidence_report",
  revision_decision_audit: "revision_decision_audit",
} as const;

export type ExportScope = keyof typeof DOCX_SCOPE_REPORT_MAP;

const REVISION_INBOX_SCOPES = new Set<ExportScope>([
  "revision_inbox_summary",
  "pending_contribution_revisions",
  "pending_publication_revisions",
  "contradiction_review",
  "weakened_evidence_report",
  "revision_decision_audit",
]);

/**
 * Builds the flat CSV/JSON/MD row set for one of the six revision-inbox
 * export scopes, reusing the same normalized items + filters the inbox API
 * and its DOCX reports already use — never a separate query.
 */
async function buildRevisionInboxExportRows(scope: ExportScope): Promise<{ rows: Record<string, unknown>[]; sparseNotice: string | null }> {
  const allItems = await getAllRevisionInboxItems();
  const pendingStatuses = ["DRAFT", "PROPOSED", "FOUNDER_REVIEW_REQUIRED"] as const;

  let items = allItems;
  let emptyMessage = "There is no revision inbox data yet.";
  if (scope === "revision_inbox_summary") {
    const summary = summarizeRevisionInbox(allItems);
    return {
      rows: [summary as unknown as Record<string, unknown>],
      sparseNotice: summary.totalPending === 0 ? "There are no pending revisions across the workspace right now." : null,
    };
  } else if (scope === "pending_contribution_revisions") {
    items = applyRevisionInboxFilters(allItems, { kind: ["contribution"], status: [...pendingStatuses] });
    emptyMessage = "No contribution revisions are currently pending review.";
  } else if (scope === "pending_publication_revisions") {
    items = applyRevisionInboxFilters(allItems, { kind: ["publication"], status: [...pendingStatuses] });
    emptyMessage = "No publication redraft revisions are currently pending review.";
  } else if (scope === "contradiction_review") {
    items = applyRevisionInboxFilters(allItems, { contradictionOnly: true });
    emptyMessage = "No revisions currently flag a contradiction.";
  } else if (scope === "weakened_evidence_report") {
    items = applyRevisionInboxFilters(allItems, { weakenedEvidenceOnly: true });
    emptyMessage = "No revisions currently indicate weakened or removed supporting evidence.";
  } else if (scope === "revision_decision_audit") {
    items = allItems.filter((i) => i.reviewedBy || i.status === "APPROVED" || i.status === "REJECTED");
    emptyMessage = "No revision decisions have been recorded yet.";
  }

  return {
    rows: items as unknown as Record<string, unknown>[],
    sparseNotice: items.length === 0 ? emptyMessage : null,
  };
}

/**
 * Generates a real export file (CSV/JSON/MD/DOCX) and uploads it to object
 * storage, returning the objectPath to store on the Export row.
 */
export async function generateExport(params: {
  exportType: "csv" | "json" | "md" | "docx";
  scope: ExportScope;
  scopeId?: string | null;
}): Promise<{ objectPath: string; note?: string }> {
  if (params.exportType === "docx") {
    const reportType = DOCX_SCOPE_REPORT_MAP[params.scope];
    if (!reportType) {
      throw new Error(`DOCX export is not available for scope: ${params.scope}`);
    }
    return generateDocxReport({
      reportType,
      scopeId: params.scopeId ?? undefined,
    });
  }

  let rows: Record<string, unknown>[] = [];
  let sparseNotice: string | null = null;

  if (REVISION_INBOX_SCOPES.has(params.scope)) {
    ({ rows, sparseNotice } = await buildRevisionInboxExportRows(params.scope));
  } else if (params.scope === "invention_registry") {
    rows = await db.select().from(inventionsTable);
    if (rows.length === 0) {
      sparseNotice =
        "There are no inventions recorded yet, so this invention registry export will be empty.";
    }
  } else if (params.scope === "project_audit") {
    if (!params.scopeId) throw new Error("scopeId is required for project_audit exports");
    const [project] = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.id, params.scopeId));
    if (!project) throw new Error("Project not found");
    if (isProjectAuditSparse(project)) {
      sparseNotice =
        "This project has little to no analyzed data (no files, evidence, or candidates recorded), so this audit export may be nearly empty.";
    }
    rows = [project as unknown as Record<string, unknown>];
  } else if (params.scope === "evidence_bundle") {
    rows = params.scopeId
      ? await db
          .select()
          .from(evidenceItemsTable)
          .where(eq(evidenceItemsTable.inventionId, params.scopeId))
      : await db.select().from(evidenceItemsTable);
    if (rows.length === 0) {
      sparseNotice = params.scopeId
        ? "This invention has no recorded evidence, so this evidence bundle export will be empty."
        : "There is no evidence recorded yet, so this evidence bundle export will be empty.";
    }
  } else {
    throw new Error(`Unsupported export scope: ${params.scope}`);
  }

  let buffer: Buffer;
  let contentType: string;
  if (params.exportType === "csv") {
    const noticeLine = sparseNotice ? `# NOTICE: ${sparseNotice}\n` : "";
    buffer = Buffer.from(`${noticeLine}${toCsv(rows)}`, "utf-8");
    contentType = "text/csv";
  } else if (params.exportType === "json") {
    const payload = sparseNotice ? { notice: sparseNotice, rows } : rows;
    buffer = Buffer.from(JSON.stringify(payload, null, 2), "utf-8");
    contentType = "application/json";
  } else {
    const noticeSection = sparseNotice ? `\n> ⚠ **${sparseNotice}**\n` : "";
    buffer = Buffer.from(
      `# Export: ${params.scope}\n${noticeSection}\n${toMarkdownTable(rows)}\n`,
      "utf-8",
    );
    contentType = "text/markdown";
  }

  const objectPath = await putBuffer(buffer, contentType);
  return { objectPath, note: sparseNotice ?? undefined };
}
