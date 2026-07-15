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
import { count, eq } from "drizzle-orm";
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
import type { DocxReportCounts } from "@workspace/api-zod";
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

async function buildInventionDisclosure(scopeId?: string): Promise<{ doc: Document; isEmpty: boolean }> {
  const inventions = scopeId
    ? await db.select().from(inventionsTable).where(eq(inventionsTable.id, scopeId))
    : await db.select().from(inventionsTable);
  const isEmpty = inventions.length === 0;

  const sections: FileChild[] = [heading("InventoraX OS — Invention Disclosure Report")];
  if (isEmpty) {
    sections.push(
      para(
        scopeId
          ? "No matching invention was found for this report."
          : "No inventions have been recorded yet. This report is empty as a result.",
      ),
    );
  }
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
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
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

async function buildContributionReport(): Promise<{ doc: Document; isEmpty: boolean }> {
  const contributions = await db.select().from(researchContributionsTable);
  const isEmpty = contributions.length === 0;
  const sections: FileChild[] = [heading("InventoraX OS — Research Contribution Report")];
  if (isEmpty) {
    sections.push(para("No research contributions have been recorded yet. This report is empty as a result."));
  }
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
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
}

async function buildEvidenceReport(scopeId?: string): Promise<{ doc: Document; isEmpty: boolean }> {
  const evidence = scopeId
    ? await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.inventionId, scopeId))
    : await db.select().from(evidenceItemsTable);
  const isEmpty = evidence.length === 0;
  const sections: FileChild[] = [heading("InventoraX OS — Evidence Report")];
  if (isEmpty) {
    sections.push(
      para(
        scopeId
          ? "No evidence has been recorded for this invention yet. This report is empty as a result."
          : "No evidence has been recorded yet. This report is empty as a result.",
      ),
    );
  }
  sections.push(
    table(
      ["Invention", "Source", "Excerpt"],
      evidence.map((e) => [e.inventionId ?? e.candidateId ?? "n/a", e.sourceId, e.excerpt.slice(0, 300)]),
    ),
  );
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
}

async function buildTimelineReport(): Promise<{ doc: Document; isEmpty: boolean }> {
  const events = await db.select().from(timelineEventsTable);
  const isEmpty = events.length === 0;
  const sections: FileChild[] = [heading("InventoraX OS — Research Timeline Report")];
  if (isEmpty) {
    sections.push(para("No timeline events have been recorded yet. This report is empty as a result."));
  }
  sections.push(
    table(
      ["Date", "Certainty", "Event Type", "Notes"],
      events.map((e) => [e.date.toISOString().slice(0, 10), e.dateCertainty, e.eventType, e.notes ?? ""]),
    ),
  );
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
}

async function buildConflictReport(): Promise<{ doc: Document; isEmpty: boolean }> {
  const conflicts = await db.select().from(sourceConflictsTable);
  const isEmpty = conflicts.length === 0;
  const sections: FileChild[] = [heading("InventoraX OS — Source Conflict Report")];
  if (isEmpty) {
    sections.push(para("No source conflicts have been detected yet. This report is empty as a result."));
  }
  sections.push(
    table(
      ["Type", "Status", "Severity", "Description"],
      conflicts.map((c) => [c.conflictType, c.status, c.severity, c.description.slice(0, 300)]),
    ),
  );
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
}

async function buildPublicationPlan(scopeId?: string): Promise<{ doc: Document; isEmpty: boolean }> {
  const pubs = scopeId
    ? await db.select().from(publicationCandidatesTable).where(eq(publicationCandidatesTable.id, scopeId))
    : await db.select().from(publicationCandidatesTable);
  const isEmpty = pubs.length === 0;
  const sections: FileChild[] = [heading("InventoraX OS — Publication Plan")];
  if (isEmpty) {
    sections.push(para("No publication candidates have been recorded yet. This report is empty as a result."));
  }
  for (const p of pubs) {
    sections.push(heading(p.workingTitle, HeadingLevel.HEADING_2));
    sections.push(para(`Type: ${p.publicationType} | Status: ${p.approvalStatus} | Readiness: ${p.readinessScore ?? "n/a"}`));
    if (p.abstractDraft) sections.push(para(p.abstractDraft));
    if (p.missingWork) sections.push(para(`Missing work: ${p.missingWork}`));
  }
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
}

async function buildDissertationPlan(scopeId?: string): Promise<{ doc: Document; isEmpty: boolean }> {
  const plans = scopeId
    ? await db.select().from(dissertationPlansTable).where(eq(dissertationPlansTable.id, scopeId))
    : await db.select().from(dissertationPlansTable);
  const isEmpty = plans.length === 0;
  const sections: FileChild[] = [heading("InventoraX OS — Dissertation Plan")];
  if (isEmpty) {
    sections.push(para("No dissertation plans have been recorded yet. This report is empty as a result."));
  }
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
  return { doc: new Document({ sections: [{ children: sections }] }), isEmpty };
}

/**
 * Lightweight per-report-type record counts, used to drive the Exports
 * page's "no data" warning without pulling every evidence item, timeline
 * event, conflict, etc. down to the client just to check `.length`.
 */
export async function getDocxReportCounts(): Promise<DocxReportCounts> {
  const [
    [inventions],
    [projects],
    [contributions],
    [evidence],
    [timelineEvents],
    [conflicts],
    [publicationCandidates],
    [dissertationPlans],
  ] = await Promise.all([
    db.select({ count: count() }).from(inventionsTable),
    db.select({ count: count() }).from(projectsTable),
    db.select({ count: count() }).from(researchContributionsTable),
    db.select({ count: count() }).from(evidenceItemsTable),
    db.select({ count: count() }).from(timelineEventsTable),
    db.select({ count: count() }).from(sourceConflictsTable),
    db.select({ count: count() }).from(publicationCandidatesTable),
    db.select({ count: count() }).from(dissertationPlansTable),
  ]);

  return {
    invention_disclosure: inventions.count,
    forensic_report: projects.count,
    contribution_report: contributions.count,
    evidence_report: evidence.count,
    timeline_report: timelineEvents.count,
    conflict_report: conflicts.count,
    publication_plan: publicationCandidates.count,
    dissertation_plan: dissertationPlans.count,
  };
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

const DOCX_REPORT_LABELS: Record<string, string> = {
  invention_disclosure: "Invention disclosure",
  forensic_report: "Project forensic report",
  contribution_report: "Research contribution report",
  evidence_report: "Evidence report",
  timeline_report: "Research timeline report",
  conflict_report: "Source conflict report",
  publication_plan: "Publication plan",
  dissertation_plan: "Dissertation plan",
};

/**
 * Report types whose builders return an `isEmpty` flag because they query a
 * single project-wide table with no natural scoping (unlike
 * invention_disclosure/forensic_report/evidence_report, which are broken
 * down per invention/project and already narrate emptiness inline).
 */
const EMPTY_DETECTABLE_REPORT_TYPES = new Set([
  "invention_disclosure",
  "contribution_report",
  "evidence_report",
  "timeline_report",
  "conflict_report",
  "publication_plan",
  "dissertation_plan",
]);

/**
 * Generates a real DOCX (not a renamed .txt) for one of the 8 Phase 3
 * report types and uploads it to object storage. Every report queries the
 * database directly at generation time — nothing here is a static template
 * with fabricated content.
 *
 * Returns the object storage path plus an optional `note` warning that
 * founders should see on the export row when the report type had no
 * underlying data to report on.
 */
export async function generateDocxReport(params: {
  reportType: string;
  scopeId?: string;
}): Promise<{ objectPath: string; note?: string }> {
  let doc: Document;
  let isEmpty = false;
  switch (params.reportType) {
    case "invention_disclosure":
      ({ doc, isEmpty } = await buildInventionDisclosure(params.scopeId));
      break;
    case "forensic_report":
      doc = await buildForensicReport(params.scopeId);
      break;
    case "contribution_report":
      ({ doc, isEmpty } = await buildContributionReport());
      break;
    case "evidence_report":
      ({ doc, isEmpty } = await buildEvidenceReport(params.scopeId));
      break;
    case "timeline_report":
      ({ doc, isEmpty } = await buildTimelineReport());
      break;
    case "conflict_report":
      ({ doc, isEmpty } = await buildConflictReport());
      break;
    case "publication_plan":
      ({ doc, isEmpty } = await buildPublicationPlan(params.scopeId));
      break;
    case "dissertation_plan":
      ({ doc, isEmpty } = await buildDissertationPlan(params.scopeId));
      break;
    default:
      throw new Error(`Unsupported DOCX report type: ${params.reportType}`);
  }
  const buffer = await Packer.toBuffer(doc);
  const objectPath = await putBuffer(buffer);
  const note =
    EMPTY_DETECTABLE_REPORT_TYPES.has(params.reportType) && isEmpty
      ? `${DOCX_REPORT_LABELS[params.reportType] ?? params.reportType} has no underlying data yet — this DOCX only contains a heading and an empty table.`
      : undefined;
  return { objectPath, note };
}
