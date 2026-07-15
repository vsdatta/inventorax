import {
  Document,
  Packer,
  Paragraph,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  TextRun,
  WidthType,
  type FileChild,
} from "docx";
import { eq } from "drizzle-orm";
import {
  db,
  inventionsTable,
  evidenceItemsTable,
  projectsTable,
  researchContributionsTable,
  timelineEventsTable,
  sourceConflictsTable,
  publicationCandidatesTable,
  dissertationPlansTable,
} from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";

const objectStorageService = new ObjectStorageService();

export const DOCX_REPORT_TYPES = [
  "invention_disclosure",
  "forensic_report",
  "contribution_report",
  "evidence_report",
  "timeline_report",
  "conflict_report",
  "publication_plan",
  "dissertation_plan",
] as const;

function heading(text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel] = HeadingLevel.HEADING_1) {
  return new Paragraph({ text, heading: level });
}

function para(text: string) {
  return new Paragraph({ children: [new TextRun(text ?? "")] });
}

function table(headers: string[], rows: string[][]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: headers.map(
          (h) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: h, bold: true })] })] }),
        ),
      }),
      ...rows.map(
        (row) =>
          new TableRow({
            children: row.map((cell) => new TableCell({ children: [para(cell)] })),
          }),
      ),
    ],
  });
}

async function buildInventionDisclosure(scopeId?: string): Promise<Document> {
  const inventions = scopeId
    ? await db.select().from(inventionsTable).where(eq(inventionsTable.id, scopeId))
    : await db.select().from(inventionsTable);

  const sections: FileChild[] = [heading("InventoraX OS — Invention Disclosure Report")];
  for (const inv of inventions) {
    sections.push(heading(inv.title, HeadingLevel.HEADING_2));
    sections.push(para(`Status: ${inv.status} | Patent label: ${inv.patentLabel}`));
    sections.push(para(inv.description));
    const evidence = await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.inventionId, inv.id));
    sections.push(heading("Supporting Evidence", HeadingLevel.HEADING_3));
    sections.push(
      table(
        ["Source ID", "Excerpt"],
        evidence.map((e) => [e.sourceId, e.excerpt.slice(0, 300)]),
      ),
    );
  }
  return new Document({ sections: [{ children: sections }] });
}

/**
 * A project audit is "sparse" when the project has no indexed files and no
 * derived evidence/candidates — i.e. the audit ran (or failed to run) but
 * produced nothing worth reporting. Founders picking such a project should
 * be warned rather than silently handed a near-empty report.
 */
export function isProjectAuditSparse(p: {
  fileCount?: number | null;
  evidenceCount?: number | null;
  candidateCount?: number | null;
  status?: string | null;
}): boolean {
  const hasData = (p.fileCount ?? 0) > 0 || (p.evidenceCount ?? 0) > 0 || (p.candidateCount ?? 0) > 0;
  return !hasData || p.status === "failed";
}

async function buildForensicReport(scopeId?: string): Promise<Document> {
  const projects = scopeId
    ? await db.select().from(projectsTable).where(eq(projectsTable.id, scopeId))
    : await db.select().from(projectsTable);
  const sections: FileChild[] = [heading("InventoraX OS — Project Forensic Audit Report")];
  for (const p of projects) {
    sections.push(heading(p.name, HeadingLevel.HEADING_2));
    sections.push(
      para(
        `Status: ${p.status} | Files: ${p.fileCount ?? "n/a"} | Evidence: ${p.evidenceCount ?? 0} | Candidates: ${p.candidateCount ?? 0}`,
      ),
    );
    if (p.error) sections.push(para(`Error: ${p.error}`));
    if (isProjectAuditSparse(p)) {
      sections.push(
        para(
          "⚠ This project has little to no analyzed data (no files, evidence, or candidates recorded). This report may be nearly empty as a result.",
        ),
      );
    }
  }
  if (projects.length === 0) {
    sections.push(para("No matching project was found for this report."));
  }
  return new Document({ sections: [{ children: sections }] });
}

async function buildContributionReport(): Promise<Document> {
  const contributions = await db.select().from(researchContributionsTable);
  const sections: FileChild[] = [heading("InventoraX OS — Research Contribution Report")];
  sections.push(
    table(
      ["Title", "Review Status", "Maturity", "Publication Readiness"],
      contributions.map((c) => [
        c.title,
        c.reviewStatus,
        String(c.maturityScore ?? "n/a"),
        c.publicationReadiness ?? "n/a",
      ]),
    ),
  );
  return new Document({ sections: [{ children: sections }] });
}

async function buildEvidenceReport(scopeId?: string): Promise<Document> {
  const evidence = scopeId
    ? await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.inventionId, scopeId))
    : await db.select().from(evidenceItemsTable);
  const sections: FileChild[] = [heading("InventoraX OS — Evidence Report")];
  sections.push(
    table(
      ["Invention", "Source", "Excerpt"],
      evidence.map((e) => [e.inventionId ?? e.candidateId ?? "n/a", e.sourceId, e.excerpt.slice(0, 300)]),
    ),
  );
  return new Document({ sections: [{ children: sections }] });
}

async function buildTimelineReport(): Promise<Document> {
  const events = await db.select().from(timelineEventsTable);
  const sections: FileChild[] = [heading("InventoraX OS — Research Timeline Report")];
  sections.push(
    table(
      ["Date", "Certainty", "Event Type", "Notes"],
      events.map((e) => [e.date.toISOString().slice(0, 10), e.dateCertainty, e.eventType, e.notes ?? ""]),
    ),
  );
  return new Document({ sections: [{ children: sections }] });
}

async function buildConflictReport(): Promise<Document> {
  const conflicts = await db.select().from(sourceConflictsTable);
  const sections: FileChild[] = [heading("InventoraX OS — Source Conflict Report")];
  sections.push(
    table(
      ["Type", "Status", "Severity", "Description"],
      conflicts.map((c) => [c.conflictType, c.status, c.severity, c.description.slice(0, 300)]),
    ),
  );
  return new Document({ sections: [{ children: sections }] });
}

async function buildPublicationPlan(scopeId?: string): Promise<Document> {
  const pubs = scopeId
    ? await db.select().from(publicationCandidatesTable).where(eq(publicationCandidatesTable.id, scopeId))
    : await db.select().from(publicationCandidatesTable);
  const sections: FileChild[] = [heading("InventoraX OS — Publication Plan")];
  for (const p of pubs) {
    sections.push(heading(p.workingTitle, HeadingLevel.HEADING_2));
    sections.push(para(`Type: ${p.publicationType} | Status: ${p.approvalStatus} | Readiness: ${p.readinessScore ?? "n/a"}`));
    if (p.abstractDraft) sections.push(para(p.abstractDraft));
    if (p.missingWork) sections.push(para(`Missing work: ${p.missingWork}`));
  }
  return new Document({ sections: [{ children: sections }] });
}

async function buildDissertationPlan(scopeId?: string): Promise<Document> {
  const plans = scopeId
    ? await db.select().from(dissertationPlansTable).where(eq(dissertationPlansTable.id, scopeId))
    : await db.select().from(dissertationPlansTable);
  const sections: FileChild[] = [heading("InventoraX OS — Dissertation Plan")];
  for (const plan of plans) {
    sections.push(heading(plan.title, HeadingLevel.HEADING_2));
    sections.push(para(`Overall readiness: ${plan.overallReadiness}`));
    const chapters = Array.isArray(plan.chapters) ? (plan.chapters as Record<string, unknown>[]) : [];
    sections.push(
      table(
        ["Chapter", "Title", "Readiness"],
        chapters.map((c, i) => [
          String(c["chapterNumber"] ?? i + 1),
          String(c["title"] ?? ""),
          String(c["readinessStatus"] ?? "n/a"),
        ]),
      ),
    );
  }
  return new Document({ sections: [{ children: sections }] });
}

async function putBuffer(buffer: Buffer): Promise<string> {
  const uploadUrl = await objectStorageService.getObjectEntityUploadURL();
  await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
    body: buffer,
  });
  return objectStorageService.normalizeObjectEntityPath(uploadUrl);
}

/**
 * Generates a real DOCX (not a renamed .txt) for one of the 8 Phase 3
 * report types and uploads it to object storage. Every report queries the
 * database directly at generation time — nothing here is a static template
 * with fabricated content.
 */
export async function generateDocxReport(params: {
  reportType: string;
  scopeId?: string;
}): Promise<string> {
  let doc: Document;
  switch (params.reportType) {
    case "invention_disclosure":
      doc = await buildInventionDisclosure(params.scopeId);
      break;
    case "forensic_report":
      doc = await buildForensicReport(params.scopeId);
      break;
    case "contribution_report":
      doc = await buildContributionReport();
      break;
    case "evidence_report":
      doc = await buildEvidenceReport(params.scopeId);
      break;
    case "timeline_report":
      doc = await buildTimelineReport();
      break;
    case "conflict_report":
      doc = await buildConflictReport();
      break;
    case "publication_plan":
      doc = await buildPublicationPlan(params.scopeId);
      break;
    case "dissertation_plan":
      doc = await buildDissertationPlan(params.scopeId);
      break;
    default:
      throw new Error(`Unsupported DOCX report type: ${params.reportType}`);
  }
  const buffer = await Packer.toBuffer(doc);
  return putBuffer(buffer);
}
