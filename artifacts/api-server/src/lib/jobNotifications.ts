import { db, notificationsTable, usersTable, type AuditEvent, type Project, type NotificationEventType } from "@workspace/db";
import { newId } from "./ids";
import { logger } from "./logger";
import { getAllRevisionInboxItems, applyRevisionInboxFilters } from "./revisionInbox";

export type JobOutcome = "completed" | "completed_with_warnings" | "failed" | "paused" | "cancelled";

export interface EmitJobNotificationParams {
  /** The project row AFTER the terminal status update has been written. */
  project: Project;
  /** The audit_events row created for this exact transition — the canonical record this notification summarizes. */
  auditEvent: AuditEvent;
  outcome: JobOutcome;
  errorMessage?: string | null;
}

/**
 * Roles that get operational visibility into every job completion/failure
 * (see roles.ts doc: FOUNDER is the apex role, ADMIN runs day-to-day
 * operations). Reviewer roles are added on top only when the run actually
 * produced founder-review-required revisions, since that's the event they
 * care about (see roles-and-ownership section of the notification spec).
 *
 * KNOWN LIMITATION: the schema has no per-project ownership/initiator
 * column (single shared workspace + global roles — see memory:
 * requireRole-implicit-founder / the roles.ts doc comment), so CONTRIBUTOR
 * and VIEWER cannot be scoped to "jobs they initiated" today. They receive
 * no job-completion notifications until initiator tracking exists.
 */
const OPERATIONAL_ROLES = ["FOUNDER", "ADMIN"] as const;
const REVIEWER_ROLES = ["RESEARCH_REVIEWER", "PATENT_REVIEWER", "ACADEMIC_REVIEWER"] as const;

async function recipientsFor(reviewRequired: boolean): Promise<string[]> {
  const allUsers = await db.select().from(usersTable);
  const allowed: readonly string[] = reviewRequired
    ? [...OPERATIONAL_ROLES, ...REVIEWER_ROLES]
    : OPERATIONAL_ROLES;
  return allUsers.filter((u) => allowed.includes((u.role ?? "").toUpperCase())).map((u) => u.id);
}

function buildMessage(params: {
  eventType: NotificationEventType;
  project: Project;
  filesSkipped: number;
  founderReviewCount: number;
  errorMessage?: string | null;
}): string {
  const { eventType, project, filesSkipped, founderReviewCount, errorMessage } = params;
  switch (eventType) {
    case "ANALYSIS_COMPLETED":
      return "Analysis completed successfully.";
    case "ANALYSIS_COMPLETED_WITH_WARNINGS": {
      const gapCount = Array.isArray(project.missingEvidence) ? project.missingEvidence.length : 0;
      return `Analysis completed with warnings. Review ${filesSkipped} skipped/failed files and ${gapCount} evidence gaps.`;
    }
    case "ANALYSIS_FAILED":
      return `Analysis failed during ${project.currentPhase ?? "an unknown phase"}. ${
        errorMessage ? `Reason: ${errorMessage}. ` : ""
      }Resume from the last checkpoint or retry from a full rebuild.`;
    case "ANALYSIS_PAUSED":
      return `Analysis paused during ${project.currentPhase ?? "an unknown phase"}. Resume when ready.`;
    case "ANALYSIS_CANCELLED":
      return "Analysis was cancelled before completion.";
    case "FOUNDER_REVIEW_REQUIRED":
      return `Analysis completed. ${founderReviewCount} founder decision${founderReviewCount === 1 ? "" : "s"} require review.`;
    default:
      return "Analysis finished.";
  }
}

/**
 * Emits one notification row per recipient for a single job transition.
 * Idempotent by construction: dedupeKey = `${auditEvent.id}:${recipientId}`
 * and the insert is ON CONFLICT DO NOTHING, so calling this twice for the
 * same audit event (retry, duplicate call, etc.) can never create a
 * duplicate row — the unique constraint is the actual source of truth, not
 * caller discipline.
 *
 * Never call this from a polling/read path — only from the exact place a
 * terminal audit_events row is created, so "user + job + final transition"
 * idempotency (see notifications.ts schema doc) holds.
 */
export async function emitJobCompletionNotification(params: EmitJobNotificationParams): Promise<void> {
  const { project, auditEvent, outcome, errorMessage } = params;

  let founderReviewCount = 0;
  let reviewCriticalCount = 0;
  let reviewHighCount = 0;
  if (outcome === "completed" || outcome === "completed_with_warnings") {
    try {
      const allItems = await getAllRevisionInboxItems();
      const projectItems = applyRevisionInboxFilters(allItems, {
        projectId: project.id,
        status: ["FOUNDER_REVIEW_REQUIRED"],
      });
      founderReviewCount = projectItems.length;
      reviewCriticalCount = projectItems.filter((i) => i.urgency === "CRITICAL").length;
      reviewHighCount = projectItems.filter((i) => i.urgency === "HIGH").length;
    } catch (err) {
      // Never let a revision-inbox lookup failure block the completion
      // notification itself — the job genuinely finished either way.
      logger.error({ err, projectId: project.id }, "emitJobCompletionNotification: revision-inbox lookup failed (non-fatal)");
    }
  }

  const baseEventType: NotificationEventType =
    outcome === "completed"
      ? "ANALYSIS_COMPLETED"
      : outcome === "completed_with_warnings"
        ? "ANALYSIS_COMPLETED_WITH_WARNINGS"
        : outcome === "failed"
          ? "ANALYSIS_FAILED"
          : outcome === "paused"
            ? "ANALYSIS_PAUSED"
            : "ANALYSIS_CANCELLED";

  // One event summarizes all resulting revisions rather than a duplicate
  // per-revision notification (see spec: Revision Inbox integration).
  const reviewRequired = founderReviewCount > 0;
  const eventType: NotificationEventType = reviewRequired ? "FOUNDER_REVIEW_REQUIRED" : baseEventType;

  const filesSkipped = project.failureCount ?? 0;
  const durationMs = project.updatedAt && project.createdAt
    ? Math.max(0, project.updatedAt.getTime() - project.createdAt.getTime())
    : null;

  const message = buildMessage({ eventType, project, filesSkipped, founderReviewCount, errorMessage });

  const payload = {
    projectName: project.name,
    sourceId: project.sourceId,
    analysisMode: project.analysisMode,
    durationMs,
    filesProcessed: project.fileCount,
    filesSkipped: project.failureCount,
    failures: project.failureCount,
    candidatesFound: project.candidateCount,
    evidenceCreated: project.evidenceCount,
    duplicateMatches: Array.isArray(project.duplicateMatches) ? project.duplicateMatches.length : null,
    revisionsProposed: founderReviewCount || null,
    founderReviewCount: reviewRequired ? founderReviewCount : null,
    reviewCriticalCount: reviewRequired ? reviewCriticalCount : null,
    reviewHighCount: reviewRequired ? reviewHighCount : null,
    reportObjectPath: project.reportObjectPath ?? null,
    errorMessage: errorMessage ?? null,
    rejectionReason: project.rejectionReason ?? null,
    message,
  };

  const recipients = await recipientsFor(reviewRequired);
  if (recipients.length === 0) return;

  const rows = recipients.map((recipientUserId) => ({
    id: newId("notif"),
    recipientUserId,
    eventType,
    projectId: project.id,
    sourceId: project.sourceId,
    auditEventId: auditEvent.id,
    payload,
    dedupeKey: `${auditEvent.id}:${recipientUserId}`,
  }));

  await db.insert(notificationsTable).values(rows).onConflictDoNothing({
    target: notificationsTable.dedupeKey,
  });
}
