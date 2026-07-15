import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  db,
  auditEventsTable,
  projectsTable,
  invalidationRecordsTable,
  inventionsTable,
  researchContributionsTable,
  publicationCandidatesTable,
  type InvalidationCause,
  type InvalidationEntityType,
  type InvalidationRecord,
} from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { computeImpactedEntities, type ImpactedEntities } from "./impactGraph";
import { persistReadinessScore } from "./commercialization";
import { generatePublicationCandidateForContribution } from "./publicationCandidates";
import {
  collectContributionSignals,
  computeContributionRecomputeProposal,
  createContributionRevision,
} from "./contributionRecompute";
import { computePublicationRedraftProposal, createPublicationRevision } from "./publicationRedraft";
import { contributionInventionLinksTable, contributionRevisionsTable, publicationRevisionsTable } from "@workspace/db";

/**
 * Invalidation engine (Phase 5): turns "what is impacted" (impactGraph.ts)
 * into a durable, explainable record of "what must be recomputed, and why".
 *
 * Only three entity types are tracked today — commercialization_readiness,
 * research_contribution, publication_candidate — because those are the
 * only downstream stages that actually have a real recompute step in this
 * codebase (see docs/INVALIDATION_ENGINE_REPORT.md for what was
 * deliberately NOT scoped: doctoral/dissertation chapters are
 * planning-only with no generation logic to invalidate, and invention-
 * candidate nearest-match comparison is never written by any code path,
 * so there is nothing to incrementally re-run for either).
 */

/** Idempotent: never opens a second ticket for the same entity + revision while one is still open. */
export async function recordInvalidation(params: {
  projectId: string;
  analysisVersion: string;
  sourceRevision: string;
  entityType: InvalidationEntityType;
  entityId: string;
  cause: InvalidationCause;
  triggeringEntityType?: string;
  triggeringEntityId?: string;
  triggeringRevision?: string;
  previousState?: unknown;
  newState?: unknown;
  explanationChain: string[];
}): Promise<{ record: InvalidationRecord; created: boolean }> {
  const [existingOpen] = await db
    .select()
    .from(invalidationRecordsTable)
    .where(
      and(
        eq(invalidationRecordsTable.entityType, params.entityType),
        eq(invalidationRecordsTable.entityId, params.entityId),
        eq(invalidationRecordsTable.sourceRevision, params.sourceRevision),
        isNull(invalidationRecordsTable.recomputedAt),
        isNull(invalidationRecordsTable.failedAt),
      ),
    )
    .limit(1);
  if (existingOpen) {
    return { record: existingOpen, created: false };
  }

  const [row] = await db
    .insert(invalidationRecordsTable)
    .values({
      id: newId("inval"),
      projectId: params.projectId,
      analysisVersion: params.analysisVersion,
      sourceRevision: params.sourceRevision,
      entityType: params.entityType,
      entityId: params.entityId,
      cause: params.cause,
      triggeringEntityType: params.triggeringEntityType,
      triggeringEntityId: params.triggeringEntityId,
      triggeringRevision: params.triggeringRevision,
      previousState: params.previousState ?? null,
      newState: params.newState ?? null,
      explanationChain: params.explanationChain,
    })
    .returning();

  await recordAuditEvent({
    action: "invalidation.recorded",
    entityType: params.entityType,
    entityId: params.entityId,
    metadata: { cause: params.cause, projectId: params.projectId, sourceRevision: params.sourceRevision },
  });

  return { record: row, created: true };
}

async function markRecomputed(
  recordId: string,
  opts: { recomputedBy?: string; auditEventId?: string },
): Promise<void> {
  await db
    .update(invalidationRecordsTable)
    .set({ recomputedAt: new Date(), recomputedBy: opts.recomputedBy ?? null, auditEventId: opts.auditEventId ?? null })
    .where(eq(invalidationRecordsTable.id, recordId));
}

async function markFailed(recordId: string, errorMessage: string): Promise<void> {
  await db
    .update(invalidationRecordsTable)
    .set({ failedAt: new Date(), errorMessage })
    .where(eq(invalidationRecordsTable.id, recordId));
}

export interface InvalidationSummary {
  sourceRevision: string;
  ticketsOpened: number;
  ticketsAlreadyOpen: number;
  byEntityType: Record<string, number>;
  gaps: string[];
}

/**
 * Reads the project's latest source_change_detected audit event, computes
 * what it impacts via the impact graph, and opens invalidation tickets for
 * every entity this codebase can actually recompute (readiness scores,
 * contributions, publication candidates). Safe to call more than once for
 * the same change — recordInvalidation's idempotency prevents duplicate
 * open tickets for the same (entity, revision).
 */
export async function invalidateFromChangeSet(projectId: string): Promise<InvalidationSummary | null> {
  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
  if (!project) return null;

  const [changeEvent] = await db
    .select()
    .from(auditEventsTable)
    .where(and(eq(auditEventsTable.entityType, "project"), eq(auditEventsTable.entityId, projectId), eq(auditEventsTable.action, "source_change_detected")))
    .orderBy(desc(auditEventsTable.createdAt))
    .limit(1);
  if (!changeEvent) return null;

  const metadata = changeEvent.metadata as {
    filesAdded?: string[];
    filesModified?: string[];
    filesRemoved?: string[];
    filesRenamed?: Array<{ from: string; to: string }>;
    sourceSha256?: string;
  } | null;
  if (!metadata) return null;

  const changedFilePaths = [
    ...(metadata.filesAdded ?? []),
    ...(metadata.filesModified ?? []),
    ...(metadata.filesRenamed ?? []).map((r) => r.to),
  ];
  const sourceRevision = metadata.sourceSha256 ?? changeEvent.id;
  const analysisVersion = `${projectId}:${changeEvent.id}`;

  const causeForFile = (filePath: string): InvalidationCause => {
    if ((metadata.filesModified ?? []).includes(filePath)) return "FILE_MODIFIED";
    if ((metadata.filesRenamed ?? []).some((r) => r.to === filePath)) return "FILE_RENAMED";
    return "SOURCE_CHANGED";
  };
  const removedCauses = (metadata.filesRemoved ?? []).length > 0 ? ["FILE_REMOVED" as const] : [];
  const primaryCause: InvalidationCause =
    changedFilePaths.length > 0 ? causeForFile(changedFilePaths[0]) : (removedCauses[0] ?? "SOURCE_CHANGED");

  const impact: ImpactedEntities = await computeImpactedEntities(projectId, changedFilePaths);

  let ticketsOpened = 0;
  let ticketsAlreadyOpen = 0;
  const byEntityType: Record<string, number> = {};
  const record = (created: boolean, entityType: string) => {
    if (created) {
      ticketsOpened++;
      byEntityType[entityType] = (byEntityType[entityType] ?? 0) + 1;
    } else {
      ticketsAlreadyOpen++;
    }
  };

  for (const inventionId of impact.impactedReadinessInventionIds) {
    const { created } = await recordInvalidation({
      projectId,
      analysisVersion,
      sourceRevision,
      entityType: "commercialization_readiness",
      entityId: inventionId,
      cause: "EVIDENCE_CHANGED",
      triggeringEntityType: "source",
      triggeringEntityId: project.sourceId,
      triggeringRevision: sourceRevision,
      explanationChain: [
        `Source ${project.sourceId} changed (revision ${sourceRevision})`,
        `Changed file(s): ${changedFilePaths.join(", ") || "(removed files only)"}`,
        `Evidence captured from this source is linked to invention ${inventionId}`,
        `Invention ${inventionId}'s commercialization-readiness score depends on that evidence`,
        `Recorded on audit event ${changeEvent.id}`,
      ],
    });
    record(created, "commercialization_readiness");
  }

  for (const contributionId of impact.impactedContributionIds) {
    const { created } = await recordInvalidation({
      projectId,
      analysisVersion,
      sourceRevision,
      entityType: "research_contribution",
      entityId: contributionId,
      cause: "EVIDENCE_CHANGED",
      triggeringEntityType: "source",
      triggeringEntityId: project.sourceId,
      triggeringRevision: sourceRevision,
      explanationChain: [
        `Source ${project.sourceId} changed (revision ${sourceRevision})`,
        `Research contribution ${contributionId} cites evidence captured from that source`,
        `Recorded on audit event ${changeEvent.id}`,
      ],
    });
    record(created, "research_contribution");
  }

  for (const publicationId of impact.impactedPublicationCandidateIds) {
    const { created } = await recordInvalidation({
      projectId,
      analysisVersion,
      sourceRevision,
      entityType: "publication_candidate",
      entityId: publicationId,
      cause: "CONTRIBUTION_CHANGED",
      triggeringEntityType: "source",
      triggeringEntityId: project.sourceId,
      triggeringRevision: sourceRevision,
      explanationChain: [
        `Source ${project.sourceId} changed (revision ${sourceRevision})`,
        `A research contribution backing publication candidate ${publicationId} was impacted`,
        `Recorded on audit event ${changeEvent.id}`,
      ],
    });
    record(created, "publication_candidate");
  }

  void primaryCause; // retained for readability of the mapping above; not persisted at the summary level
  return { sourceRevision, ticketsOpened, ticketsAlreadyOpen, byEntityType, gaps: impact.gaps };
}

export interface ScopedRecomputeResult {
  recomputedCount: number;
  failedCount: number;
  entityIds: string[];
}

/**
 * Recomputes exactly the inventions that have an open (unresolved)
 * commercialization-readiness invalidation ticket — never a full sweep.
 * Every entity NOT in this list is "reused": its last computed score is
 * left untouched, which is the actual performance claim this function
 * makes measurable (see recomputedCount vs. the caller's own count of
 * total scored inventions for "entities reused").
 */
export async function recomputeInvalidatedReadinessScores(opts: {
  actorUserId?: string;
  entityIds?: string[];
}): Promise<ScopedRecomputeResult> {
  const openTickets = await db
    .select()
    .from(invalidationRecordsTable)
    .where(
      and(
        eq(invalidationRecordsTable.entityType, "commercialization_readiness"),
        isNull(invalidationRecordsTable.recomputedAt),
        isNull(invalidationRecordsTable.failedAt),
        ...(opts.entityIds ? [inArray(invalidationRecordsTable.entityId, opts.entityIds)] : []),
      ),
    );

  const inventionIds = Array.from(new Set(openTickets.map((t) => t.entityId)));
  let recomputedCount = 0;
  let failedCount = 0;
  for (const inventionId of inventionIds) {
    const ticketsForEntity = openTickets.filter((t) => t.entityId === inventionId);
    try {
      const [invention] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, inventionId));
      if (!invention) throw new Error(`invention ${inventionId} not found`);
      await persistReadinessScore(invention, { actorUserId: opts.actorUserId, trigger: "audit_cascade" });
      for (const ticket of ticketsForEntity) {
        await markRecomputed(ticket.id, { recomputedBy: opts.actorUserId });
      }
      recomputedCount++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const ticket of ticketsForEntity) {
        await markFailed(ticket.id, message);
      }
      failedCount++;
    }
  }
  return { recomputedCount, failedCount, entityIds: inventionIds };
}

export interface RevisionRecomputeResult extends ScopedRecomputeResult {
  revisionsProposedCount: number;
  reviewRequiredCount: number;
  revisionIds: string[];
}

/**
 * Resolves open research_contribution invalidation tickets (Phase 6 — the
 * first of the two gaps this phase closes; previously these tickets opened
 * and were never resolved by anything). Routine numeric refreshes are
 * applied directly to the live row; anything substantive (a proposed prose
 * change, a new contradiction, weakened evidence on an already-canonical
 * contribution, or a linkage change) instead creates a
 * contribution_revisions row and never touches the live row — see
 * contributionRecompute.ts for the full policy. Either way the ticket only
 * resolves once that outcome is durably recorded.
 */
export async function recomputeInvalidatedResearchContributions(opts: {
  actorUserId?: string;
  entityIds?: string[];
}): Promise<RevisionRecomputeResult> {
  const openTickets = await db
    .select()
    .from(invalidationRecordsTable)
    .where(
      and(
        eq(invalidationRecordsTable.entityType, "research_contribution"),
        isNull(invalidationRecordsTable.recomputedAt),
        isNull(invalidationRecordsTable.failedAt),
        ...(opts.entityIds ? [inArray(invalidationRecordsTable.entityId, opts.entityIds)] : []),
      ),
    );

  const contributionIds = Array.from(new Set(openTickets.map((t) => t.entityId)));
  let recomputedCount = 0;
  let revisionsProposedCount = 0;
  let reviewRequiredCount = 0;
  let failedCount = 0;
  const revisionIds: string[] = [];

  for (const contributionId of contributionIds) {
    const ticketsForEntity = openTickets.filter((t) => t.entityId === contributionId);
    try {
      const [contribution] = await db
        .select()
        .from(researchContributionsTable)
        .where(eq(researchContributionsTable.id, contributionId));
      if (!contribution) throw new Error(`research contribution ${contributionId} not found`);

      const signals = await collectContributionSignals(contribution);
      const links = await db
        .select()
        .from(contributionInventionLinksTable)
        .where(eq(contributionInventionLinksTable.contributionId, contributionId));
      const proposal = await computeContributionRecomputeProposal(contribution, signals, {
        previousLinkedInventionIds: links.map((l) => l.inventionId),
      });

      if (proposal.isSubstantive) {
        const revision = await createContributionRevision({
          contribution,
          proposal,
          sourceAnalysisVersion: ticketsForEntity[0]?.analysisVersion,
          invalidationRecordId: ticketsForEntity[0]?.id,
          status: "FOUNDER_REVIEW_REQUIRED",
          createdBy: opts.actorUserId,
        });
        revisionIds.push(revision.id);
        revisionsProposedCount++;
        reviewRequiredCount++;
      } else if (proposal.changedFields.length > 0) {
        await db
          .update(researchContributionsTable)
          .set(proposal.proposedFields)
          .where(eq(researchContributionsTable.id, contributionId));
      }

      for (const ticket of ticketsForEntity) {
        await markRecomputed(ticket.id, { recomputedBy: opts.actorUserId });
      }
      recomputedCount++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const ticket of ticketsForEntity) {
        await markFailed(ticket.id, message);
      }
      failedCount++;
    }
  }

  return { recomputedCount, failedCount, entityIds: contributionIds, revisionsProposedCount, reviewRequiredCount, revisionIds };
}

/**
 * Resolves open publication_candidate invalidation tickets by proposing a
 * safe re-draft (Phase 6 — the second gap closed this phase). Unlike the
 * prior behavior (idempotent regeneration that could never actually change
 * founder-edited content because generatePublicationCandidateForContribution
 * no-ops once a row exists), this now computes a real diff against the
 * candidate's current backing contribution and stores it as a
 * publication_revisions row — the live candidate row is never mutated here.
 * The very first candidate for a contribution (created via the manual
 * POST /publication-candidates route, not this path) still uses
 * generatePublicationCandidateForContribution directly, since there's
 * nothing to diff against yet.
 */
export async function recomputeInvalidatedPublicationCandidates(opts: {
  actorUserId?: string;
  entityIds?: string[];
}): Promise<RevisionRecomputeResult> {
  const openTickets = await db
    .select()
    .from(invalidationRecordsTable)
    .where(
      and(
        eq(invalidationRecordsTable.entityType, "publication_candidate"),
        isNull(invalidationRecordsTable.recomputedAt),
        isNull(invalidationRecordsTable.failedAt),
        ...(opts.entityIds ? [inArray(invalidationRecordsTable.entityId, opts.entityIds)] : []),
      ),
    );

  const publicationIds = Array.from(new Set(openTickets.map((t) => t.entityId)));
  let recomputedCount = 0;
  let revisionsProposedCount = 0;
  let reviewRequiredCount = 0;
  let failedCount = 0;
  const revisionIds: string[] = [];

  for (const publicationId of publicationIds) {
    const ticketsForEntity = openTickets.filter((t) => t.entityId === publicationId);
    try {
      const [publication] = await db
        .select()
        .from(publicationCandidatesTable)
        .where(eq(publicationCandidatesTable.id, publicationId));
      if (!publication) throw new Error(`publication candidate ${publicationId} not found`);
      const [contribution] = await db
        .select()
        .from(researchContributionsTable)
        .where(eq(researchContributionsTable.id, publication.contributionId));
      if (!contribution) throw new Error(`contribution ${publication.contributionId} not found`);

      const proposal = await computePublicationRedraftProposal(publication, contribution);
      if (proposal.changedFields.length > 0) {
        const isSubstantive = proposal.removedSupport.length > 0 || proposal.newSupport.length > 0;
        const revision = await createPublicationRevision({
          candidate: publication,
          proposal,
          sourceAnalysisVersion: ticketsForEntity[0]?.analysisVersion,
          invalidationRecordId: ticketsForEntity[0]?.id,
          status: isSubstantive ? "FOUNDER_REVIEW_REQUIRED" : "PROPOSED",
          createdBy: opts.actorUserId,
        });
        revisionIds.push(revision.id);
        revisionsProposedCount++;
        if (isSubstantive) reviewRequiredCount++;
      } else {
        // Nothing changed at all — still touch generatePublicationCandidateForContribution's
        // idempotent path so a candidate with literally zero drift stays consistent
        // with manually-triggered generation.
        await generatePublicationCandidateForContribution(contribution, {
          createdBy: opts.actorUserId,
          trigger: "auto_on_approval",
        });
      }

      for (const ticket of ticketsForEntity) {
        await markRecomputed(ticket.id, { recomputedBy: opts.actorUserId });
      }
      recomputedCount++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const ticket of ticketsForEntity) {
        await markFailed(ticket.id, message);
      }
      failedCount++;
    }
  }
  return { recomputedCount, failedCount, entityIds: publicationIds, revisionsProposedCount, reviewRequiredCount, revisionIds };
}

export interface InvalidationExplanation {
  entityType: string;
  entityId: string;
  status: "waiting" | "recomputed" | "failed" | "never_invalidated";
  cause?: InvalidationCause;
  explanationChain?: string[];
  invalidatedAt?: Date;
  recomputedAt?: Date | null;
  errorMessage?: string | null;
  auditEventId?: string | null;
}

/** The "why is this stale" answer for one entity — always from a real, persisted ticket. */
export async function explainInvalidation(
  entityType: InvalidationEntityType,
  entityId: string,
): Promise<InvalidationExplanation> {
  const [latest] = await db
    .select()
    .from(invalidationRecordsTable)
    .where(and(eq(invalidationRecordsTable.entityType, entityType), eq(invalidationRecordsTable.entityId, entityId)))
    .orderBy(desc(invalidationRecordsTable.invalidatedAt))
    .limit(1);
  if (!latest) {
    return { entityType, entityId, status: "never_invalidated" };
  }
  const status = latest.failedAt ? "failed" : latest.recomputedAt ? "recomputed" : "waiting";
  return {
    entityType,
    entityId,
    status,
    cause: latest.cause as InvalidationCause,
    explanationChain: latest.explanationChain as string[],
    invalidatedAt: latest.invalidatedAt,
    recomputedAt: latest.recomputedAt,
    errorMessage: latest.errorMessage,
    auditEventId: latest.auditEventId,
  };
}

export interface ChangeIntelligenceSummary {
  projectId: string;
  latestSourceRevision: string | null;
  impact: ImpactedEntities | null;
  waiting: number;
  recomputed: number;
  failed: number;
  byEntityType: Record<string, { waiting: number; recomputed: number; failed: number }>;
  revisionsProposed: number;
  reviewRequired: number;
  approvedRevisions: number;
  rejectedRevisions: number;
}

/** Powers the Change Intelligence panel — every number here is a real count from invalidation_records, never a placeholder. */
export async function getChangeIntelligenceSummary(projectId: string): Promise<ChangeIntelligenceSummary> {
  const rows = await db
    .select()
    .from(invalidationRecordsTable)
    .where(eq(invalidationRecordsTable.projectId, projectId));

  const byEntityType: Record<string, { waiting: number; recomputed: number; failed: number }> = {};
  let waiting = 0;
  let recomputed = 0;
  let failed = 0;
  let latestSourceRevision: string | null = null;
  for (const row of rows) {
    const bucket = byEntityType[row.entityType] ?? { waiting: 0, recomputed: 0, failed: 0 };
    if (row.failedAt) {
      bucket.failed++;
      failed++;
    } else if (row.recomputedAt) {
      bucket.recomputed++;
      recomputed++;
    } else {
      bucket.waiting++;
      waiting++;
    }
    byEntityType[row.entityType] = bucket;
    latestSourceRevision = row.sourceRevision;
  }

  // Research contributions/publication candidates are not project-scoped
  // entities themselves, so revision counts are traced back to *this*
  // project's own invalidation tickets via invalidationRecordId — the only
  // honest way to attribute a revision to a project without inventing a
  // projectId column on a genuinely global table.
  const ticketIds = rows
    .filter((r) => r.entityType === "research_contribution" || r.entityType === "publication_candidate")
    .map((r) => r.id);
  let revisionsProposed = 0;
  let reviewRequired = 0;
  let approvedRevisions = 0;
  let rejectedRevisions = 0;
  if (ticketIds.length > 0) {
    const [contribRevisions, pubRevisions] = await Promise.all([
      db.select().from(contributionRevisionsTable).where(inArray(contributionRevisionsTable.invalidationRecordId, ticketIds)),
      db.select().from(publicationRevisionsTable).where(inArray(publicationRevisionsTable.invalidationRecordId, ticketIds)),
    ]);
    const allRevisions = [...contribRevisions, ...pubRevisions];
    revisionsProposed = allRevisions.length;
    reviewRequired = allRevisions.filter((r) => r.status === "FOUNDER_REVIEW_REQUIRED").length;
    approvedRevisions = allRevisions.filter((r) => r.status === "APPROVED").length;
    rejectedRevisions = allRevisions.filter((r) => r.status === "REJECTED").length;
  }

  const [project] = await db.select().from(projectsTable).where(eq(projectsTable.id, projectId));
  let impact: ImpactedEntities | null = null;
  if (project) {
    const [changeEvent] = await db
      .select()
      .from(auditEventsTable)
      .where(and(eq(auditEventsTable.entityType, "project"), eq(auditEventsTable.entityId, projectId), eq(auditEventsTable.action, "source_change_detected")))
      .orderBy(desc(auditEventsTable.createdAt))
      .limit(1);
    const metadata = changeEvent?.metadata as {
      filesAdded?: string[];
      filesModified?: string[];
      filesRenamed?: Array<{ from: string; to: string }>;
    } | null;
    if (metadata) {
      const changedFilePaths = [
        ...(metadata.filesAdded ?? []),
        ...(metadata.filesModified ?? []),
        ...(metadata.filesRenamed ?? []).map((r) => r.to),
      ];
      impact = await computeImpactedEntities(projectId, changedFilePaths);
    }
  }

  return {
    projectId,
    latestSourceRevision,
    impact,
    waiting,
    recomputed,
    failed,
    byEntityType,
    revisionsProposed,
    reviewRequired,
    approvedRevisions,
    rejectedRevisions,
  };
}
