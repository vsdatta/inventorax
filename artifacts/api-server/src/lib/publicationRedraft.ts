import { desc, eq, inArray } from "drizzle-orm";
import {
  db,
  publicationRevisionsTable,
  contributionInventionLinksTable,
  type PublicationCandidate,
  type ResearchContribution,
  type PublicationRevision,
} from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { groundedJsonCompletion } from "./researchAI";

export interface PublicationRedraftProposal {
  proposedFields: Partial<PublicationCandidate>;
  changedFields: string[];
  unchangedFields: string[];
  changedEvidenceIds: string[];
  changedInventionIds: string[];
  changedContributionSummary: string | null;
  removedSupport: string[];
  newSupport: string[];
  rationale: string;
  aiAssistanceDisclosure: string | null;
}

/**
 * Computes a proposed re-draft for a publication candidate against its
 * current backing contribution — never mutates the candidate. Numeric
 * fields (readinessScore) and structural citation lists are safe to
 * recompute plainly; abstractDraft/methodologyRequirements/
 * validationRequirements/missingWork are prose and only proposed, never
 * applied without approval (see docs/CONTRIBUTION_RECOMPUTE_AUDIT.md
 * section 4).
 */
export async function computePublicationRedraftProposal(
  candidate: PublicationCandidate,
  contribution: ResearchContribution,
): Promise<PublicationRedraftProposal> {
  const links = await db
    .select()
    .from(contributionInventionLinksTable)
    .where(eq(contributionInventionLinksTable.contributionId, contribution.id));
  const currentInventionIds = links.map((l) => l.inventionId);
  const currentEvidenceIds = contribution.evidenceIds ?? [];

  const priorInventionIds = candidate.supportingInventionIds ?? [];
  const priorEvidenceIds = candidate.evidenceIds ?? [];

  const removedInventionIds = priorInventionIds.filter((id) => !currentInventionIds.includes(id));
  const addedInventionIds = currentInventionIds.filter((id) => !priorInventionIds.includes(id));
  const removedEvidenceIds = priorEvidenceIds.filter((id) => !currentEvidenceIds.includes(id));
  const addedEvidenceIds = currentEvidenceIds.filter((id) => !priorEvidenceIds.includes(id));

  const removedSupport = [
    ...removedInventionIds.map((id) => `Invention ${id} no longer linked to backing contribution`),
    ...removedEvidenceIds.map((id) => `Evidence ${id} no longer cited by backing contribution`),
  ];
  const newSupport = [
    ...addedInventionIds.map((id) => `Invention ${id} newly linked to backing contribution`),
    ...addedEvidenceIds.map((id) => `Evidence ${id} newly cited by backing contribution`),
  ];

  const changedFields: string[] = [];
  const unchangedFields: string[] = [];
  const proposedFields: Partial<PublicationCandidate> = {};

  if (removedInventionIds.length > 0 || addedInventionIds.length > 0) {
    proposedFields.supportingInventionIds = currentInventionIds;
    changedFields.push("supportingInventionIds");
  } else {
    unchangedFields.push("supportingInventionIds");
  }
  if (removedEvidenceIds.length > 0 || addedEvidenceIds.length > 0) {
    proposedFields.evidenceIds = currentEvidenceIds;
    changedFields.push("evidenceIds");
  } else {
    unchangedFields.push("evidenceIds");
  }

  // Readiness score is a plain number derived from real signals (evidence
  // count, missing-work presence) — safe to recompute, not prose.
  const proposedReadiness = Math.max(
    0,
    Math.min(100, 40 + currentEvidenceIds.length * 10 - removedEvidenceIds.length * 15),
  );
  if (proposedReadiness !== candidate.readinessScore) {
    proposedFields.readinessScore = proposedReadiness;
    changedFields.push("readinessScore");
  } else {
    unchangedFields.push("readinessScore");
  }

  let aiAssistanceDisclosure: string | null = null;
  let changedContributionSummary: string | null = null;
  if (removedSupport.length > 0 || newSupport.length > 0) {
    changedContributionSummary = `Backing contribution "${contribution.title}" changed support: ${[...newSupport, ...removedSupport].join("; ")}.`;
    const ai = await groundedJsonCompletion({
      system:
        "You are helping refresh a publication abstract given a change in its " +
        "backing research contribution's supporting evidence/inventions. Only " +
        "propose new abstract/methodology/validation text if the change is " +
        "material; otherwise return the fields unchanged. Respond with strict " +
        'JSON: {"abstractDraft":string,"methodologyRequirements":string,' +
        '"validationRequirements":string,"missingWork":string,"changed":boolean,"disclosure":string}.',
      user: `Working title: ${candidate.workingTitle}\nCurrent abstract: ${candidate.abstractDraft ?? "(none)"}\nSupport changes: ${[...newSupport, ...removedSupport].join("; ")}\nContribution mechanism: ${contribution.mechanismSummary ?? "(none)"}`,
    });
    if (ai && ai.changed) {
      for (const field of ["abstractDraft", "methodologyRequirements", "validationRequirements", "missingWork"] as const) {
        if (typeof ai[field] === "string") {
          proposedFields[field] = ai[field] as string;
          changedFields.push(field);
        }
      }
      aiAssistanceDisclosure =
        typeof ai.disclosure === "string"
          ? ai.disclosure
          : "Proposed abstract/methodology/validation text was AI-drafted from the updated contribution; founder or academic reviewer must verify before approval.";
    } else {
      unchangedFields.push("abstractDraft", "methodologyRequirements", "validationRequirements", "missingWork");
    }
  } else {
    unchangedFields.push("abstractDraft", "methodologyRequirements", "validationRequirements", "missingWork");
  }

  const rationale =
    removedSupport.length > 0 || newSupport.length > 0
      ? `Backing contribution's support changed: ${[...newSupport, ...removedSupport].join("; ")}.`
      : "Routine readiness/citation refresh from current contribution state; no support changed.";

  return {
    proposedFields,
    changedFields,
    unchangedFields,
    changedEvidenceIds: [...addedEvidenceIds, ...removedEvidenceIds],
    changedInventionIds: [...addedInventionIds, ...removedInventionIds],
    changedContributionSummary,
    removedSupport,
    newSupport,
    rationale,
    aiAssistanceDisclosure,
  };
}

/**
 * Creates a publication revision row proposing a re-draft. Never mutates
 * the live publication_candidates row — approval is a separate, explicit
 * step (see approvePublicationRevision).
 */
export async function createPublicationRevision(params: {
  candidate: PublicationCandidate;
  proposal: PublicationRedraftProposal;
  sourceAnalysisVersion?: string;
  invalidationRecordId?: string;
  status: "PROPOSED" | "FOUNDER_REVIEW_REQUIRED";
  createdBy?: string;
}): Promise<PublicationRevision> {
  const [row] = await db
    .insert(publicationRevisionsTable)
    .values({
      id: newId("prev"),
      publicationCandidateId: params.candidate.id,
      previousVersion: params.candidate,
      proposedVersion: { ...params.candidate, ...params.proposal.proposedFields },
      sourceAnalysisVersion: params.sourceAnalysisVersion ?? null,
      invalidationRecordId: params.invalidationRecordId ?? null,
      changedEvidenceIds: params.proposal.changedEvidenceIds,
      changedInventionIds: params.proposal.changedInventionIds,
      changedContributionSummary: params.proposal.changedContributionSummary,
      removedSupport: params.proposal.removedSupport,
      newSupport: params.proposal.newSupport,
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
    action: "publication_revision.proposed",
    entityType: "publication_revision",
    entityId: row.id,
    metadata: {
      publicationCandidateId: params.candidate.id,
      status: params.status,
      changedFields: params.proposal.changedFields,
    },
  });

  return row;
}

export async function listPublicationRevisions(publicationCandidateId: string): Promise<PublicationRevision[]> {
  return db
    .select()
    .from(publicationRevisionsTable)
    .where(eq(publicationRevisionsTable.publicationCandidateId, publicationCandidateId))
    .orderBy(desc(publicationRevisionsTable.createdAt));
}

export async function getPublicationRevisionsByIds(ids: string[]): Promise<PublicationRevision[]> {
  if (ids.length === 0) return [];
  return db.select().from(publicationRevisionsTable).where(inArray(publicationRevisionsTable.id, ids));
}
