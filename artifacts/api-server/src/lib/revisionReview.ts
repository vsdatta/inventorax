import { eq } from "drizzle-orm";
import {
  db,
  contributionRevisionsTable,
  publicationRevisionsTable,
  researchContributionsTable,
  publicationCandidatesTable,
  type ContributionRevision,
  type PublicationRevision,
} from "@workspace/db";
import { recordAuditEvent } from "./audit";

/**
 * Shared approve/reject/restore semantics for both revision tables (Phase
 * 6). Reused rather than duplicated because the safety contract is
 * identical: approving copies proposedVersion's changed fields onto the
 * live row, rejecting only marks the revision (never touches the live
 * row), and restoring un-does an approval by copying previousVersion's
 * changed fields back — always from the revision's own recorded snapshot,
 * never by re-deriving state, so "restore" is always exact.
 */

function pick<T extends Record<string, unknown>>(obj: T, fields: string[]): Partial<T> {
  const out: Partial<T> = {};
  for (const f of fields) {
    if (f in obj) (out as Record<string, unknown>)[f] = obj[f];
  }
  return out;
}

export async function approveContributionRevision(
  revisionId: string,
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<ContributionRevision> {
  const [revision] = await db.select().from(contributionRevisionsTable).where(eq(contributionRevisionsTable.id, revisionId));
  if (!revision) throw new Error(`contribution revision ${revisionId} not found`);
  if (revision.status === "APPROVED") return revision;
  if (revision.status === "REJECTED" || revision.status === "SUPERSEDED") {
    throw new Error(`Cannot approve a revision with status ${revision.status}`);
  }

  const proposed = revision.proposedVersion as Record<string, unknown>;
  const fieldsToApply = pick(proposed, revision.changedFields);
  await db.update(researchContributionsTable).set(fieldsToApply).where(eq(researchContributionsTable.id, revision.contributionId));

  const [updated] = await db
    .update(contributionRevisionsTable)
    .set({ status: "APPROVED", reviewedBy: opts.actorUserId, reviewedAt: new Date(), reviewNotes: opts.reviewNotes ?? null })
    .where(eq(contributionRevisionsTable.id, revisionId))
    .returning();

  await recordAuditEvent({
    actorUserId: opts.actorUserId,
    action: "contribution_revision.approved",
    entityType: "contribution_revision",
    entityId: revisionId,
    metadata: { contributionId: revision.contributionId, changedFields: revision.changedFields },
  });
  return updated;
}

export async function rejectContributionRevision(
  revisionId: string,
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<ContributionRevision> {
  const [revision] = await db.select().from(contributionRevisionsTable).where(eq(contributionRevisionsTable.id, revisionId));
  if (!revision) throw new Error(`contribution revision ${revisionId} not found`);
  if (revision.status === "APPROVED") throw new Error("Cannot reject an already-approved revision; restore it instead");

  const [updated] = await db
    .update(contributionRevisionsTable)
    .set({ status: "REJECTED", reviewedBy: opts.actorUserId, reviewedAt: new Date(), reviewNotes: opts.reviewNotes ?? null })
    .where(eq(contributionRevisionsTable.id, revisionId))
    .returning();

  await recordAuditEvent({
    actorUserId: opts.actorUserId,
    action: "contribution_revision.rejected",
    entityType: "contribution_revision",
    entityId: revisionId,
    metadata: { contributionId: revision.contributionId, reviewNotes: opts.reviewNotes },
  });
  return updated;
}

export async function restoreContributionRevision(
  revisionId: string,
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<ContributionRevision> {
  const [revision] = await db.select().from(contributionRevisionsTable).where(eq(contributionRevisionsTable.id, revisionId));
  if (!revision) throw new Error(`contribution revision ${revisionId} not found`);
  if (revision.status !== "APPROVED") throw new Error("Only an approved revision can be restored");

  const previous = revision.previousVersion as Record<string, unknown>;
  const fieldsToRestore = pick(previous, revision.changedFields);
  await db.update(researchContributionsTable).set(fieldsToRestore).where(eq(researchContributionsTable.id, revision.contributionId));

  const [updated] = await db
    .update(contributionRevisionsTable)
    .set({ status: "SUPERSEDED", reviewedBy: opts.actorUserId, reviewedAt: new Date(), reviewNotes: opts.reviewNotes ?? "Restored to pre-revision state" })
    .where(eq(contributionRevisionsTable.id, revisionId))
    .returning();

  await recordAuditEvent({
    actorUserId: opts.actorUserId,
    action: "contribution_revision.restored",
    entityType: "contribution_revision",
    entityId: revisionId,
    metadata: { contributionId: revision.contributionId, restoredFields: revision.changedFields },
  });
  return updated;
}

export async function approvePublicationRevision(
  revisionId: string,
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<PublicationRevision> {
  const [revision] = await db.select().from(publicationRevisionsTable).where(eq(publicationRevisionsTable.id, revisionId));
  if (!revision) throw new Error(`publication revision ${revisionId} not found`);
  if (revision.status === "APPROVED") return revision;
  if (revision.status === "REJECTED" || revision.status === "SUPERSEDED") {
    throw new Error(`Cannot approve a revision with status ${revision.status}`);
  }

  const proposed = revision.proposedVersion as Record<string, unknown>;
  const fieldsToApply = pick(proposed, revision.changedFields);
  await db
    .update(publicationCandidatesTable)
    .set(fieldsToApply)
    .where(eq(publicationCandidatesTable.id, revision.publicationCandidateId));

  const [updated] = await db
    .update(publicationRevisionsTable)
    .set({ status: "APPROVED", reviewedBy: opts.actorUserId, reviewedAt: new Date(), reviewNotes: opts.reviewNotes ?? null })
    .where(eq(publicationRevisionsTable.id, revisionId))
    .returning();

  await recordAuditEvent({
    actorUserId: opts.actorUserId,
    action: "publication_revision.approved",
    entityType: "publication_revision",
    entityId: revisionId,
    metadata: { publicationCandidateId: revision.publicationCandidateId, changedFields: revision.changedFields },
  });
  return updated;
}

export async function rejectPublicationRevision(
  revisionId: string,
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<PublicationRevision> {
  const [revision] = await db.select().from(publicationRevisionsTable).where(eq(publicationRevisionsTable.id, revisionId));
  if (!revision) throw new Error(`publication revision ${revisionId} not found`);
  if (revision.status === "APPROVED") throw new Error("Cannot reject an already-approved revision; restore it instead");

  const [updated] = await db
    .update(publicationRevisionsTable)
    .set({ status: "REJECTED", reviewedBy: opts.actorUserId, reviewedAt: new Date(), reviewNotes: opts.reviewNotes ?? null })
    .where(eq(publicationRevisionsTable.id, revisionId))
    .returning();

  await recordAuditEvent({
    actorUserId: opts.actorUserId,
    action: "publication_revision.rejected",
    entityType: "publication_revision",
    entityId: revisionId,
    metadata: { publicationCandidateId: revision.publicationCandidateId, reviewNotes: opts.reviewNotes },
  });
  return updated;
}

export async function restorePublicationRevision(
  revisionId: string,
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<PublicationRevision> {
  const [revision] = await db.select().from(publicationRevisionsTable).where(eq(publicationRevisionsTable.id, revisionId));
  if (!revision) throw new Error(`publication revision ${revisionId} not found`);
  if (revision.status !== "APPROVED") throw new Error("Only an approved revision can be restored");

  const previous = revision.previousVersion as Record<string, unknown>;
  const fieldsToRestore = pick(previous, revision.changedFields);
  await db
    .update(publicationCandidatesTable)
    .set(fieldsToRestore)
    .where(eq(publicationCandidatesTable.id, revision.publicationCandidateId));

  const [updated] = await db
    .update(publicationRevisionsTable)
    .set({ status: "SUPERSEDED", reviewedBy: opts.actorUserId, reviewedAt: new Date(), reviewNotes: opts.reviewNotes ?? "Restored to pre-revision state" })
    .where(eq(publicationRevisionsTable.id, revisionId))
    .returning();

  await recordAuditEvent({
    actorUserId: opts.actorUserId,
    action: "publication_revision.restored",
    entityType: "publication_revision",
    entityId: revisionId,
    metadata: { publicationCandidateId: revision.publicationCandidateId, restoredFields: revision.changedFields },
  });
  return updated;
}
