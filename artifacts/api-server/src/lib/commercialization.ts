import { desc, eq, or } from "drizzle-orm";
import {
  db,
  evidenceItemsTable,
  validationRecordsTable,
  inventionComparisonsTable,
  type Invention,
} from "@workspace/db";

export interface ReadinessFactor {
  label: string;
  met: boolean;
  weight: number;
  detail: string;
}

export interface ReadinessResult {
  score: number;
  factors: ReadinessFactor[];
  rationale: string;
}

/**
 * Timestamp of the most recent change to any signal the readiness score
 * depends on: the invention row itself (status, patent label, disclosure,
 * AI-assistance), its evidence items, its validation records, and any
 * duplicate/near-duplicate comparisons involving it. Used to detect when a
 * previously-computed score has gone stale, regardless of which code path
 * (manual edit, background audit, extraction pipeline) made the change.
 */
export async function getLastRelevantChangeAt(invention: Invention): Promise<Date> {
  const [latestEvidence] = await db
    .select({ createdAt: evidenceItemsTable.createdAt })
    .from(evidenceItemsTable)
    .where(eq(evidenceItemsTable.inventionId, invention.id))
    .orderBy(desc(evidenceItemsTable.createdAt))
    .limit(1);

  const [latestValidation] = await db
    .select({ createdAt: validationRecordsTable.createdAt })
    .from(validationRecordsTable)
    .where(eq(validationRecordsTable.inventionId, invention.id))
    .orderBy(desc(validationRecordsTable.createdAt))
    .limit(1);

  const [latestComparison] = await db
    .select({ createdAt: inventionComparisonsTable.createdAt })
    .from(inventionComparisonsTable)
    .where(
      or(
        eq(inventionComparisonsTable.inventionAId, invention.id),
        eq(inventionComparisonsTable.inventionBId, invention.id),
      ),
    )
    .orderBy(desc(inventionComparisonsTable.createdAt))
    .limit(1);

  const candidates = [
    invention.updatedAt,
    latestEvidence?.createdAt,
    latestValidation?.createdAt,
    latestComparison?.createdAt,
  ].filter((d): d is Date => Boolean(d));

  return candidates.reduce((latest, d) => (d > latest ? d : latest), invention.updatedAt);
}

/**
 * Rule-based, explainable commercialization-readiness score (0-100) for an
 * invention. Deliberately NOT AI-generated: every factor is a real signal
 * already recorded elsewhere in the registry (evidence, disclosure,
 * validation, review status, patent-path progress, unresolved duplicate
 * conflicts). This keeps the score available even without an AI key and
 * always defensible — a founder can see exactly which factor moved it.
 */
export async function computeCommercializationReadiness(
  invention: Invention,
): Promise<ReadinessResult> {
  const evidence = await db
    .select()
    .from(evidenceItemsTable)
    .where(eq(evidenceItemsTable.inventionId, invention.id));

  const validations = await db
    .select()
    .from(validationRecordsTable)
    .where(eq(validationRecordsTable.inventionId, invention.id));

  const comparisons = await db
    .select()
    .from(inventionComparisonsTable)
    .where(
      or(
        eq(inventionComparisonsTable.inventionAId, invention.id),
        eq(inventionComparisonsTable.inventionBId, invention.id),
      ),
    );
  const unresolvedDuplicateSignal = comparisons.some((c) =>
    ["EXACT_DUPLICATE", "NEAR_DUPLICATE"].includes(c.classification),
  );

  const factors: ReadinessFactor[] = [
    {
      label: "Evidence linked",
      weight: 20,
      met: evidence.length > 0,
      detail:
        evidence.length > 0
          ? `${evidence.length} evidence excerpt(s) on record`
          : "No evidence excerpts are linked to this invention yet",
    },
    {
      label: "Inventorship disclosure recorded",
      weight: 15,
      met: Boolean(invention.inventorshipDisclosure),
      detail: invention.inventorshipDisclosure
        ? "Founder has recorded how this invention was conceived"
        : "No inventorship disclosure recorded yet",
    },
    {
      label: "AI-assistance disclosure resolved",
      weight: 10,
      met: invention.aiAssistanceUsed !== "unknown",
      detail:
        invention.aiAssistanceUsed !== "unknown"
          ? `AI assistance disclosed as "${invention.aiAssistanceUsed}"`
          : "AI-assistance status is still \"unknown\"",
    },
    {
      label: "Verified/reviewed status",
      weight: 20,
      met: ["VERIFIED", "EVIDENCE_LINKED"].includes(invention.status),
      detail: `Current status: ${invention.status}`,
    },
    {
      label: "Patent path chosen",
      weight: 15,
      met: invention.patentLabel !== "none",
      detail:
        invention.patentLabel !== "none"
          ? `Patent label set to "${invention.patentLabel}"`
          : "No patent support label has been assigned yet",
    },
    {
      label: "Independently validated",
      weight: 15,
      met: validations.length > 0,
      detail:
        validations.length > 0
          ? `${validations.length} validation record(s) on file`
          : "No validation records (runtime test, code review, expert review) recorded",
    },
    {
      label: "No unresolved duplicate signal",
      weight: 5,
      met: !unresolvedDuplicateSignal,
      detail: unresolvedDuplicateSignal
        ? "This invention has an unresolved EXACT/NEAR duplicate comparison"
        : "No unresolved duplicate/near-duplicate comparisons found",
    },
  ];

  const score = factors.reduce((sum, f) => sum + (f.met ? f.weight : 0), 0);
  const unmet = factors.filter((f) => !f.met).map((f) => f.label);
  const rationale =
    unmet.length === 0
      ? "All tracked readiness factors are satisfied."
      : `Score reflects ${factors.length - unmet.length}/${factors.length} factors met. Missing: ${unmet.join(", ")}.`;

  return { score, factors, rationale };
}
