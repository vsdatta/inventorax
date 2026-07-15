import { inArray } from "drizzle-orm";
import { db, contributionRevisionsTable, publicationRevisionsTable } from "@workspace/db";
import { recordAuditEvent } from "./audit";
import { rejectContributionRevision, rejectPublicationRevision } from "./revisionReview";
import type { RevisionKind } from "./revisionInbox";

/**
 * Bulk actions for the Global Revision Inbox — deliberately the *safe*
 * subset only (reject / assign / mark-reviewed / export). Bulk approve,
 * bulk restore, and bulk overwrite are intentionally not implemented here:
 * those remain single-item, founder-deliberate actions in
 * revisionReview.ts, never something a bulk selection can trigger.
 *
 * Every action still writes one audit event per affected revision, never
 * one aggregate event, so the audit trail is identical in granularity to
 * doing the same actions one at a time.
 */

export interface BulkItemRef {
  id: string;
  kind: RevisionKind;
}

export interface BulkActionOutcome {
  id: string;
  kind: RevisionKind;
  ok: boolean;
  error?: string;
}

export interface BulkActionResult {
  succeeded: number;
  failed: number;
  outcomes: BulkActionOutcome[];
}

/**
 * Bulk reject. Per-item authorization mirrors the existing single-item
 * routes exactly: contribution-revision reject is FOUNDER-only; publication-
 * revision reject allows FOUNDER or ACADEMIC_REVIEWER. Callers must pass the
 * actor's resolved role so each item can be checked independently — a mixed
 * batch can partially succeed (e.g. an ACADEMIC_REVIEWER's batch rejects the
 * publication items and reports the contribution items as failed with a
 * clear reason), it never silently no-ops.
 */
export async function bulkRejectRevisions(
  items: BulkItemRef[],
  opts: { actorUserId: string; actorRole: string; reviewNotes?: string },
): Promise<BulkActionResult> {
  const outcomes: BulkActionOutcome[] = [];
  for (const item of items) {
    try {
      if (item.kind === "contribution") {
        if (opts.actorRole !== "FOUNDER") {
          throw new Error("Only FOUNDER may reject a contribution revision");
        }
        await rejectContributionRevision(item.id, { actorUserId: opts.actorUserId, reviewNotes: opts.reviewNotes });
      } else {
        if (opts.actorRole !== "FOUNDER" && opts.actorRole !== "ACADEMIC_REVIEWER") {
          throw new Error("Only FOUNDER or ACADEMIC_REVIEWER may reject a publication revision");
        }
        await rejectPublicationRevision(item.id, { actorUserId: opts.actorUserId, reviewNotes: opts.reviewNotes });
      }
      outcomes.push({ id: item.id, kind: item.kind, ok: true });
    } catch (err) {
      outcomes.push({ id: item.id, kind: item.kind, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { succeeded: outcomes.filter((o) => o.ok).length, failed: outcomes.filter((o) => !o.ok).length, outcomes };
}

/**
 * Bulk-assigns a reviewer (advisory field only — never gates
 * approve/reject/restore authorization). Route-level requireRole(["ADMIN"])
 * already restricts who can call this at all (FOUNDER implicitly allowed).
 */
export async function bulkAssignReviewer(
  items: BulkItemRef[],
  opts: { actorUserId: string; assignee: string },
): Promise<BulkActionResult> {
  const contributionIds = items.filter((i) => i.kind === "contribution").map((i) => i.id);
  const publicationIds = items.filter((i) => i.kind === "publication").map((i) => i.id);
  const outcomes: BulkActionOutcome[] = [];

  if (contributionIds.length > 0) {
    const rows = await db
      .update(contributionRevisionsTable)
      .set({ assignedReviewer: opts.assignee })
      .where(inArray(contributionRevisionsTable.id, contributionIds))
      .returning({ id: contributionRevisionsTable.id });
    const foundIds = new Set(rows.map((r) => r.id));
    for (const id of contributionIds) {
      outcomes.push({ id, kind: "contribution", ok: foundIds.has(id), error: foundIds.has(id) ? undefined : "not found" });
      if (foundIds.has(id)) {
        await recordAuditEvent({
          actorUserId: opts.actorUserId,
          action: "contribution_revision.reviewer_assigned",
          entityType: "contribution_revision",
          entityId: id,
          metadata: { assignee: opts.assignee },
        });
      }
    }
  }

  if (publicationIds.length > 0) {
    const rows = await db
      .update(publicationRevisionsTable)
      .set({ assignedReviewer: opts.assignee })
      .where(inArray(publicationRevisionsTable.id, publicationIds))
      .returning({ id: publicationRevisionsTable.id });
    const foundIds = new Set(rows.map((r) => r.id));
    for (const id of publicationIds) {
      outcomes.push({ id, kind: "publication", ok: foundIds.has(id), error: foundIds.has(id) ? undefined : "not found" });
      if (foundIds.has(id)) {
        await recordAuditEvent({
          actorUserId: opts.actorUserId,
          action: "publication_revision.reviewer_assigned",
          entityType: "publication_revision",
          entityId: id,
          metadata: { assignee: opts.assignee },
        });
      }
    }
  }

  return { succeeded: outcomes.filter((o) => o.ok).length, failed: outcomes.filter((o) => !o.ok).length, outcomes };
}

/**
 * Records that a reviewer looked at a revision without approving/rejecting
 * it — sets reviewedBy/reviewedAt/reviewNotes but deliberately leaves
 * `status` untouched, so it can never be mistaken for an approval/rejection
 * in the revision's own history. Distinct from approve/reject, which always
 * change status.
 */
export async function bulkMarkReviewedWithoutApproval(
  items: BulkItemRef[],
  opts: { actorUserId: string; reviewNotes?: string },
): Promise<BulkActionResult> {
  const contributionIds = items.filter((i) => i.kind === "contribution").map((i) => i.id);
  const publicationIds = items.filter((i) => i.kind === "publication").map((i) => i.id);
  const outcomes: BulkActionOutcome[] = [];
  const now = new Date();

  if (contributionIds.length > 0) {
    const rows = await db
      .update(contributionRevisionsTable)
      .set({ reviewedBy: opts.actorUserId, reviewedAt: now, reviewNotes: opts.reviewNotes ?? null })
      .where(inArray(contributionRevisionsTable.id, contributionIds))
      .returning({ id: contributionRevisionsTable.id });
    const foundIds = new Set(rows.map((r) => r.id));
    for (const id of contributionIds) {
      outcomes.push({ id, kind: "contribution", ok: foundIds.has(id), error: foundIds.has(id) ? undefined : "not found" });
      if (foundIds.has(id)) {
        await recordAuditEvent({
          actorUserId: opts.actorUserId,
          action: "contribution_revision.marked_reviewed",
          entityType: "contribution_revision",
          entityId: id,
          metadata: { reviewNotes: opts.reviewNotes },
        });
      }
    }
  }

  if (publicationIds.length > 0) {
    const rows = await db
      .update(publicationRevisionsTable)
      .set({ reviewedBy: opts.actorUserId, reviewedAt: now, reviewNotes: opts.reviewNotes ?? null })
      .where(inArray(publicationRevisionsTable.id, publicationIds))
      .returning({ id: publicationRevisionsTable.id });
    const foundIds = new Set(rows.map((r) => r.id));
    for (const id of publicationIds) {
      outcomes.push({ id, kind: "publication", ok: foundIds.has(id), error: foundIds.has(id) ? undefined : "not found" });
      if (foundIds.has(id)) {
        await recordAuditEvent({
          actorUserId: opts.actorUserId,
          action: "publication_revision.marked_reviewed",
          entityType: "publication_revision",
          entityId: id,
          metadata: { reviewNotes: opts.reviewNotes },
        });
      }
    }
  }

  return { succeeded: outcomes.filter((o) => o.ok).length, failed: outcomes.filter((o) => !o.ok).length, outcomes };
}
