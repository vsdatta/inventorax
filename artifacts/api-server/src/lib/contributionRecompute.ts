import { and, desc, eq, inArray } from "drizzle-orm";
import {
  db,
  contributionInventionLinksTable,
  validationRecordsTable,
  limitationRecordsTable,
  evidenceAssessmentsTable,
  contributionRevisionsTable,
  type ResearchContribution,
  type ContributionRevision,
} from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { groundedJsonCompletion } from "./researchAI";

/**
 * Deterministic, explainable recompute signals for one research contribution
 * — same "rule-based, not AI-generated" convention as commercialization
 * readiness (see memory: deterministic-scoring-over-ai). AI is only used
 * afterward, optionally, to propose a refreshed prose summary grounded in
 * these same facts — never to invent the maturity/gap numbers themselves.
 */
export interface ContributionSignals {
  maturityScore: number;
  publicationReadiness: "not_ready" | "drafting" | "ready";
  missingEvidenceNotes: string;
  recommendedNextActions: string[];
  contradictionIndicators: string[];
  evidenceCoverageScore: number;
  linkedInventionIds: string[];
  validationCount: number;
  weakestEvidenceStatus: string | null;
}

/** Loads every real signal this recompute depends on — no synthesized data. */
export async function collectContributionSignals(
  contribution: ResearchContribution,
): Promise<ContributionSignals> {
  const [links, validations, limitations, assessments] = await Promise.all([
    db
      .select()
      .from(contributionInventionLinksTable)
      .where(eq(contributionInventionLinksTable.contributionId, contribution.id)),
    db.select().from(validationRecordsTable).where(eq(validationRecordsTable.contributionId, contribution.id)),
    db.select().from(limitationRecordsTable).where(eq(limitationRecordsTable.contributionId, contribution.id)),
    db
      .select()
      .from(evidenceAssessmentsTable)
      .where(
        and(
          eq(evidenceAssessmentsTable.entityType, "research_contribution"),
          eq(evidenceAssessmentsTable.entityId, contribution.id),
        ),
      ),
  ]);

  const evidenceIds = contribution.evidenceIds ?? [];
  const evidenceCount = evidenceIds.length;

  const contradictionIndicators: string[] = [];
  const conflictingAssessments = assessments.filter(
    (a) => a.status === "CONFLICTING" || (a.opposingEvidenceIds ?? []).length > 0,
  );
  for (const a of conflictingAssessments) {
    contradictionIndicators.push(
      `Evidence assessment ${a.id} flags conflicting/opposing evidence (status: ${a.status}).`,
    );
  }
  // Two validation records with opposite plain-language outcomes on the same
  // contribution is a real, checkable contradiction signal — not invented.
  const positiveWords = ["pass", "confirmed", "verified", "success", "validated"];
  const negativeWords = ["fail", "contradict", "did not", "unable", "rejected", "inconsistent"];
  const hasPositive = validations.some((v) => positiveWords.some((w) => v.result.toLowerCase().includes(w)));
  const hasNegative = validations.some((v) => negativeWords.some((w) => v.result.toLowerCase().includes(w)));
  if (hasPositive && hasNegative) {
    contradictionIndicators.push(
      "Validation records disagree: at least one records a pass-like outcome and another a fail-like outcome.",
    );
  }

  const latestAssessment = assessments.sort(
    (a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0),
  )[0];
  const evidenceCoverageScore = latestAssessment
    ? latestAssessment.overallScore
    : Math.min(100, evidenceCount * 25);

  const factorsMet = [
    Boolean(contribution.mechanismSummary),
    Boolean(contribution.noveltyStatement),
    evidenceCount >= 2,
    validations.length > 0,
    contradictionIndicators.length === 0,
    limitations.length > 0 || Boolean(contribution.limitations),
  ];
  const maturityScore = Math.round((factorsMet.filter(Boolean).length / factorsMet.length) * 100);

  const publicationReadiness: ContributionSignals["publicationReadiness"] =
    maturityScore < 40 ? "not_ready" : maturityScore < 75 ? "drafting" : "ready";

  const missingNotes: string[] = [];
  if (!contribution.mechanismSummary) missingNotes.push("no mechanism summary");
  if (!contribution.noveltyStatement) missingNotes.push("no novelty statement");
  if (evidenceCount < 2) missingNotes.push(`only ${evidenceCount} evidence citation(s), fewer than 2`);
  if (validations.length === 0) missingNotes.push("no validation records");
  if (limitations.length === 0 && !contribution.limitations) missingNotes.push("no documented limitations");
  if (contradictionIndicators.length > 0) missingNotes.push("unresolved contradictions in supporting evidence");

  const recommendedNextActions = missingNotes.map((n) => `Address: ${n}`);

  return {
    maturityScore,
    publicationReadiness,
    missingEvidenceNotes: missingNotes.length > 0 ? missingNotes.join("; ") : "No gaps identified.",
    recommendedNextActions,
    contradictionIndicators,
    evidenceCoverageScore,
    linkedInventionIds: links.map((l) => l.inventionId),
    validationCount: validations.length,
    weakestEvidenceStatus: assessments.length > 0 ? assessments.map((a) => a.status).sort()[0] : null,
  };
}

export interface ContributionRecomputeProposal {
  proposedFields: Partial<ResearchContribution>;
  changedFields: string[];
  unchangedFields: string[];
  isSubstantive: boolean;
  substantiveReasons: string[];
  rationale: string;
  aiAssistanceDisclosure: string | null;
}

const NUMERIC_SAFE_FIELDS: (keyof ResearchContribution)[] = [
  "maturityScore",
  "publicationReadiness",
  "recommendedNextActions",
];

/**
 * Computes what would change on this contribution without writing anything.
 * Distinguishes "safe numeric refresh" fields (maturityScore,
 * publicationReadiness, recommendedNextActions — auto-appliable) from
 * "substantive" changes (a proposed prose refresh, a new contradiction, or a
 * linkage/validation change) which must go through founder review — see
 * docs/CONTRIBUTION_RECOMPUTE_AUDIT.md section 3.
 */
export async function computeContributionRecomputeProposal(
  contribution: ResearchContribution,
  signals: ContributionSignals,
  opts: { previousLinkedInventionIds?: string[]; previousContradictionCount?: number } = {},
): Promise<ContributionRecomputeProposal> {
  const proposedFields: Partial<ResearchContribution> = {
    maturityScore: signals.maturityScore,
    publicationReadiness: signals.publicationReadiness,
    recommendedNextActions: signals.recommendedNextActions,
  };

  const changedFields: string[] = [];
  const unchangedFields: string[] = [];
  for (const field of NUMERIC_SAFE_FIELDS) {
    const before = JSON.stringify(contribution[field] ?? null);
    const after = JSON.stringify(proposedFields[field] ?? null);
    if (before !== after) changedFields.push(field);
    else unchangedFields.push(field);
  }

  const substantiveReasons: string[] = [];
  if (signals.contradictionIndicators.length > (opts.previousContradictionCount ?? 0)) {
    substantiveReasons.push("A new contradiction was detected in supporting evidence.");
  }
  if (opts.previousLinkedInventionIds) {
    const prev = new Set(opts.previousLinkedInventionIds);
    const now = new Set(signals.linkedInventionIds);
    const changed = prev.size !== now.size || [...prev].some((id) => !now.has(id));
    if (changed) substantiveReasons.push("Linked invention(s) changed since the last review.");
  }
  if (signals.evidenceCoverageScore < 50 && contribution.reviewStatus === "canonical") {
    substantiveReasons.push("Evidence support for an already-approved contribution has weakened materially.");
  }

  // Only propose a refreshed prose summary when grounded — never invent one
  // if AI is unavailable, and never let it silently become "substantive"
  // without a real reason to review it.
  let aiAssistanceDisclosure: string | null = null;
  if (substantiveReasons.length > 0) {
    const ai = await groundedJsonCompletion({
      system:
        "You are helping refresh a research contribution's mechanism summary " +
        "given updated evidence. Only propose a change if the existing summary " +
        "is now inaccurate or incomplete given the facts provided; otherwise " +
        'return the original text unchanged. Respond with strict JSON: ' +
        '{"mechanismSummary":string,"changed":boolean,"disclosure":string}.',
      user: `Current mechanism summary: ${contribution.mechanismSummary ?? "(none)"}\nContradiction indicators: ${signals.contradictionIndicators.join("; ") || "(none)"}\nMissing evidence notes: ${signals.missingEvidenceNotes}`,
    });
    if (ai && ai.changed && typeof ai.mechanismSummary === "string") {
      proposedFields.mechanismSummary = ai.mechanismSummary;
      changedFields.push("mechanismSummary");
      aiAssistanceDisclosure =
        typeof ai.disclosure === "string"
          ? ai.disclosure
          : "Proposed mechanism-summary text was AI-drafted from current evidence; founder must verify before approval.";
    } else {
      unchangedFields.push("mechanismSummary");
    }
  } else {
    unchangedFields.push("mechanismSummary");
  }

  const isSubstantive = substantiveReasons.length > 0 || changedFields.includes("mechanismSummary");
  const rationale =
    substantiveReasons.length > 0
      ? `Substantive review required: ${substantiveReasons.join("; ")}`
      : `Routine numeric refresh from current evidence/validation signals (maturity ${contribution.maturityScore ?? "unset"} -> ${signals.maturityScore}).`;

  return { proposedFields, changedFields, unchangedFields, isSubstantive, substantiveReasons, rationale, aiAssistanceDisclosure };
}

/** Creates a contribution revision row (never mutates the live contribution). */
export async function createContributionRevision(params: {
  contribution: ResearchContribution;
  proposal: ContributionRecomputeProposal;
  sourceAnalysisVersion?: string;
  invalidationRecordId?: string;
  status: "PROPOSED" | "FOUNDER_REVIEW_REQUIRED";
  createdBy?: string;
}): Promise<ContributionRevision> {
  const [row] = await db
    .insert(contributionRevisionsTable)
    .values({
      id: newId("crev"),
      contributionId: params.contribution.id,
      previousVersion: params.contribution,
      proposedVersion: { ...params.contribution, ...params.proposal.proposedFields },
      sourceAnalysisVersion: params.sourceAnalysisVersion ?? null,
      invalidationRecordId: params.invalidationRecordId ?? null,
      evidenceIds: params.contribution.evidenceIds ?? [],
      citationIds: [],
      changedFields: params.proposal.changedFields,
      unchangedFields: params.proposal.unchangedFields,
      rationale: params.proposal.rationale,
      aiAssistanceDisclosure: params.proposal.aiAssistanceDisclosure,
      status: params.status,
      createdBy: params.createdBy,
    })
    .returning();

  await recordAuditEvent({
    actorUserId: params.createdBy,
    action: "contribution_revision.proposed",
    entityType: "contribution_revision",
    entityId: row.id,
    metadata: { contributionId: params.contribution.id, status: params.status, changedFields: params.proposal.changedFields },
  });

  return row;
}

export async function listContributionRevisions(contributionId: string): Promise<ContributionRevision[]> {
  return db
    .select()
    .from(contributionRevisionsTable)
    .where(eq(contributionRevisionsTable.contributionId, contributionId))
    .orderBy(desc(contributionRevisionsTable.createdAt));
}

export async function getContributionRevisionsByIds(ids: string[]): Promise<ContributionRevision[]> {
  if (ids.length === 0) return [];
  return db.select().from(contributionRevisionsTable).where(inArray(contributionRevisionsTable.id, ids));
}
