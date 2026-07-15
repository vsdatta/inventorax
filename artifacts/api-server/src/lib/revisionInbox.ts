import { desc, inArray } from "drizzle-orm";
import {
  db,
  contributionRevisionsTable,
  publicationRevisionsTable,
  researchContributionsTable,
  publicationCandidatesTable,
  invalidationRecordsTable,
  projectsTable,
  type ContributionRevision,
  type PublicationRevision,
  type RevisionStatus,
} from "@workspace/db";

/**
 * Global Founder Revision Inbox — read/aggregation layer only.
 *
 * Both contribution_revisions and publication_revisions share the exact
 * same safety contract and column shape (see contentRevisions.ts). This
 * module normalizes both into one RevisionInboxItem so a founder can see
 * every pending revision across the whole workspace in one feed, without
 * introducing a third parallel table. Nothing here ever mutates a revision
 * or a live entity — that stays in revisionReview.ts / revisionInboxActions.ts.
 */

export type RevisionKind = "contribution" | "publication";

export type UrgencyLevel = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export interface RevisionInboxItem {
  id: string;
  kind: RevisionKind;
  entityId: string; // contributionId or publicationCandidateId
  entityTitle: string;
  projectId: string | null;
  projectTitle: string | null;
  status: RevisionStatus;
  changedFields: string[];
  unchangedFields: string[];
  rationale: string;
  aiAssistanceDisclosure: string | null;
  createdBy: string | null;
  createdAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNotes: string | null;
  assignedReviewer: string | null;
  invalidationRecordId: string | null;
  auditEventId: string | null;
  hasContradiction: boolean;
  hasWeakenedEvidence: boolean;
  hasLinkedInventionChange: boolean;
  ageDays: number;
  urgency: UrgencyLevel;
  urgencyReasons: string[];
}

export interface RevisionInboxFilters {
  status?: RevisionStatus[];
  kind?: RevisionKind[];
  contradictionOnly?: boolean;
  weakenedEvidenceOnly?: boolean;
  linkedInventionChangeOnly?: boolean;
  projectId?: string;
  reviewer?: string; // matches assignedReviewer OR reviewedBy
  minAgeDays?: number;
  urgency?: UrgencyLevel[];
}

const CONTRADICTION_KEYWORDS = ["contradiction", "conflicting", "disagree"];

/** Same rule-based-not-AI convention as commercializationReadiness / contribution recompute (see memory: deterministic-scoring-over-ai). */
function detectContradiction(rationale: string, substantiveHints: string[]): boolean {
  const haystack = `${rationale} ${substantiveHints.join(" ")}`.toLowerCase();
  return CONTRADICTION_KEYWORDS.some((kw) => haystack.includes(kw));
}

function ageInDays(createdAt: Date): number {
  return Math.floor((Date.now() - createdAt.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Deterministic, explainable urgency — every factor is a real field already
 * on the revision row, never an AI judgment call. Reasons are always
 * returned alongside the level so the UI can show "why" without re-deriving
 * it. Overdue pending items are bumped exactly one level (never above
 * CRITICAL) so age alone can't manufacture a false CRITICAL.
 */
function computeUrgency(params: {
  status: RevisionStatus;
  hasContradiction: boolean;
  hasWeakenedEvidence: boolean;
  hasLinkedInventionChange: boolean;
  ageDays: number;
  isPending: boolean;
}): { level: UrgencyLevel; reasons: string[] } {
  const reasons: string[] = [];
  let level: UrgencyLevel;

  if (params.status === "FOUNDER_REVIEW_REQUIRED" && params.hasContradiction) {
    level = "CRITICAL";
    reasons.push("Founder review is required and a contradiction was detected in the underlying signals.");
  } else if (params.status === "FOUNDER_REVIEW_REQUIRED" && params.hasWeakenedEvidence) {
    level = "CRITICAL";
    reasons.push("Founder review is required because supporting evidence/citations were removed.");
  } else if (params.status === "FOUNDER_REVIEW_REQUIRED") {
    level = "HIGH";
    reasons.push("Founder review is required.");
  } else if (params.status === "PROPOSED" && (params.hasWeakenedEvidence || params.hasLinkedInventionChange)) {
    level = "HIGH";
    reasons.push(
      params.hasWeakenedEvidence
        ? "Proposed revision reflects removed evidence/citation support."
        : "Proposed revision reflects a change in linked invention(s).",
    );
  } else if (params.status === "PROPOSED") {
    level = "MEDIUM";
    reasons.push("Proposed revision awaiting review.");
  } else {
    level = "LOW";
    reasons.push("Draft or already-resolved revision.");
  }

  if (params.isPending && params.ageDays > 14) {
    const bumped: Record<UrgencyLevel, UrgencyLevel> = {
      LOW: "MEDIUM",
      MEDIUM: "HIGH",
      HIGH: "CRITICAL",
      CRITICAL: "CRITICAL",
    };
    if (bumped[level] !== level) {
      reasons.push(`Overdue: ${params.ageDays} days without a decision (bumped one urgency level).`);
    }
    level = bumped[level];
  }

  return { level, reasons };
}

const URGENCY_ORDER: Record<UrgencyLevel, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
const PENDING_STATUSES: RevisionStatus[] = ["DRAFT", "PROPOSED", "FOUNDER_REVIEW_REQUIRED"];

async function resolveProjectAttribution(
  invalidationRecordIds: string[],
): Promise<Map<string, { projectId: string; projectTitle: string }>> {
  if (invalidationRecordIds.length === 0) return new Map();
  const tickets = await db
    .select()
    .from(invalidationRecordsTable)
    .where(inArray(invalidationRecordsTable.id, invalidationRecordIds));
  const projectIds = Array.from(new Set(tickets.map((t) => t.projectId)));
  const projects = projectIds.length
    ? await db.select().from(projectsTable).where(inArray(projectsTable.id, projectIds))
    : [];
  const projectTitleById = new Map(projects.map((p) => [p.id, p.name]));
  const out = new Map<string, { projectId: string; projectTitle: string }>();
  for (const ticket of tickets) {
    out.set(ticket.id, {
      projectId: ticket.projectId,
      projectTitle: projectTitleById.get(ticket.projectId) ?? "(unknown project)",
    });
  }
  return out;
}

function toContributionItem(
  row: ContributionRevision,
  titleById: Map<string, string>,
  projectByTicket: Map<string, { projectId: string; projectTitle: string }>,
): RevisionInboxItem {
  const substantiveHints = [row.rationale, ...(row.changedFields ?? [])];
  const hasContradiction = detectContradiction(row.rationale, substantiveHints);
  // A contribution revision weakens evidence when its rationale says so
  // (the only substantive reason string contributionRecompute.ts emits for
  // this case) — same real-signal convention as the contradiction check.
  const hasWeakenedEvidence = row.rationale.toLowerCase().includes("weakened materially");
  const hasLinkedInventionChange = row.rationale.toLowerCase().includes("linked invention");
  const age = ageInDays(row.createdAt);
  const isPending = PENDING_STATUSES.includes(row.status as RevisionStatus);
  const { level, reasons } = computeUrgency({
    status: row.status as RevisionStatus,
    hasContradiction,
    hasWeakenedEvidence,
    hasLinkedInventionChange,
    ageDays: age,
    isPending,
  });
  const attribution = row.invalidationRecordId ? projectByTicket.get(row.invalidationRecordId) : undefined;

  return {
    id: row.id,
    kind: "contribution",
    entityId: row.contributionId,
    entityTitle: titleById.get(row.contributionId) ?? "(contribution not found)",
    projectId: attribution?.projectId ?? null,
    projectTitle: attribution?.projectTitle ?? null,
    status: row.status as RevisionStatus,
    changedFields: row.changedFields,
    unchangedFields: row.unchangedFields,
    rationale: row.rationale,
    aiAssistanceDisclosure: row.aiAssistanceDisclosure,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    reviewNotes: row.reviewNotes,
    assignedReviewer: row.assignedReviewer,
    invalidationRecordId: row.invalidationRecordId,
    auditEventId: row.auditEventId,
    hasContradiction,
    hasWeakenedEvidence,
    hasLinkedInventionChange,
    ageDays: age,
    urgency: level,
    urgencyReasons: reasons,
  };
}

function toPublicationItem(
  row: PublicationRevision,
  titleById: Map<string, string>,
  projectByTicket: Map<string, { projectId: string; projectTitle: string }>,
): RevisionInboxItem {
  const hasContradiction = detectContradiction(row.rationale, [row.changedContributionSummary ?? ""]);
  const hasWeakenedEvidence = (row.removedSupport as string[] | null)?.length ? true : false;
  const hasLinkedInventionChange = (row.changedInventionIds ?? []).length > 0;
  const age = ageInDays(row.createdAt);
  const isPending = PENDING_STATUSES.includes(row.status as RevisionStatus);
  const { level, reasons } = computeUrgency({
    status: row.status as RevisionStatus,
    hasContradiction,
    hasWeakenedEvidence,
    hasLinkedInventionChange,
    ageDays: age,
    isPending,
  });
  const attribution = row.invalidationRecordId ? projectByTicket.get(row.invalidationRecordId) : undefined;

  return {
    id: row.id,
    kind: "publication",
    entityId: row.publicationCandidateId,
    entityTitle: titleById.get(row.publicationCandidateId) ?? "(publication candidate not found)",
    projectId: attribution?.projectId ?? null,
    projectTitle: attribution?.projectTitle ?? null,
    status: row.status as RevisionStatus,
    changedFields: row.changedFields,
    unchangedFields: row.unchangedFields,
    rationale: row.rationale,
    aiAssistanceDisclosure: row.aiAssistanceDisclosure,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    reviewNotes: row.reviewNotes,
    assignedReviewer: row.assignedReviewer,
    invalidationRecordId: row.invalidationRecordId,
    auditEventId: row.auditEventId,
    hasContradiction,
    hasWeakenedEvidence,
    hasLinkedInventionChange,
    ageDays: age,
    urgency: level,
    urgencyReasons: reasons,
  };
}

/** Loads and normalizes every revision across both tables — the single source of truth for the inbox. */
export async function getAllRevisionInboxItems(): Promise<RevisionInboxItem[]> {
  const [contribRows, pubRows] = await Promise.all([
    db.select().from(contributionRevisionsTable).orderBy(desc(contributionRevisionsTable.createdAt)),
    db.select().from(publicationRevisionsTable).orderBy(desc(publicationRevisionsTable.createdAt)),
  ]);

  const contributionIds = Array.from(new Set(contribRows.map((r) => r.contributionId)));
  const publicationIds = Array.from(new Set(pubRows.map((r) => r.publicationCandidateId)));
  const [contributions, publications] = await Promise.all([
    contributionIds.length
      ? db.select().from(researchContributionsTable).where(inArray(researchContributionsTable.id, contributionIds))
      : Promise.resolve([]),
    publicationIds.length
      ? db.select().from(publicationCandidatesTable).where(inArray(publicationCandidatesTable.id, publicationIds))
      : Promise.resolve([]),
  ]);
  const contributionTitleById = new Map(contributions.map((c) => [c.id, c.title]));
  const publicationTitleById = new Map(publications.map((p) => [p.id, p.workingTitle]));

  const allTicketIds = Array.from(
    new Set(
      [...contribRows.map((r) => r.invalidationRecordId), ...pubRows.map((r) => r.invalidationRecordId)].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  );
  const projectByTicket = await resolveProjectAttribution(allTicketIds);

  const items: RevisionInboxItem[] = [
    ...contribRows.map((r) => toContributionItem(r, contributionTitleById, projectByTicket)),
    ...pubRows.map((r) => toPublicationItem(r, publicationTitleById, projectByTicket)),
  ];

  return items.sort((a, b) => {
    const urgencyDiff = URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency];
    if (urgencyDiff !== 0) return urgencyDiff;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}

export function applyRevisionInboxFilters(
  items: RevisionInboxItem[],
  filters: RevisionInboxFilters,
): RevisionInboxItem[] {
  return items.filter((item) => {
    if (filters.status && !filters.status.includes(item.status)) return false;
    if (filters.kind && !filters.kind.includes(item.kind)) return false;
    if (filters.contradictionOnly && !item.hasContradiction) return false;
    if (filters.weakenedEvidenceOnly && !item.hasWeakenedEvidence) return false;
    if (filters.linkedInventionChangeOnly && !item.hasLinkedInventionChange) return false;
    if (filters.projectId && item.projectId !== filters.projectId) return false;
    if (filters.reviewer && item.assignedReviewer !== filters.reviewer && item.reviewedBy !== filters.reviewer) return false;
    if (filters.minAgeDays !== undefined && item.ageDays < filters.minAgeDays) return false;
    if (filters.urgency && !filters.urgency.includes(item.urgency)) return false;
    return true;
  });
}

export interface RevisionInboxSummary {
  totalPending: number;
  pendingContributionRevisions: number;
  pendingPublicationRevisions: number;
  contradictions: number;
  weakenedEvidence: number;
  overdue: number; // pending, ageDays > 14
  approvedToday: number;
  rejectedToday: number;
  byUrgency: Record<UrgencyLevel, number>;
}

/** Powers the inbox summary cards and the nav notification badge — every count is a live read, no stored notification row. */
export function summarizeRevisionInbox(items: RevisionInboxItem[]): RevisionInboxSummary {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const pending = items.filter((i) => PENDING_STATUSES.includes(i.status));
  const byUrgency: Record<UrgencyLevel, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const item of pending) byUrgency[item.urgency]++;

  return {
    totalPending: pending.length,
    pendingContributionRevisions: pending.filter((i) => i.kind === "contribution").length,
    pendingPublicationRevisions: pending.filter((i) => i.kind === "publication").length,
    contradictions: pending.filter((i) => i.hasContradiction).length,
    weakenedEvidence: pending.filter((i) => i.hasWeakenedEvidence).length,
    overdue: pending.filter((i) => i.ageDays > 14).length,
    approvedToday: items.filter((i) => i.status === "APPROVED" && i.reviewedAt && i.reviewedAt >= startOfToday).length,
    rejectedToday: items.filter((i) => i.status === "REJECTED" && i.reviewedAt && i.reviewedAt >= startOfToday).length,
    byUrgency,
  };
}
