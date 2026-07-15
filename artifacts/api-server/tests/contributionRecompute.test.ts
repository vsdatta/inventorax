import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  researchContributionsTable,
  contributionInventionLinksTable,
  validationRecordsTable,
  evidenceAssessmentsTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import {
  collectContributionSignals,
  computeContributionRecomputeProposal,
  createContributionRevision,
  listContributionRevisions,
} from "../src/lib/contributionRecompute";

async function seedContribution(overrides: Partial<typeof researchContributionsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(researchContributionsTable)
    .values({
      id: newId("rc"),
      title: "Contribution recompute fixture",
      ...overrides,
    })
    .returning();
  return row;
}

describe("collectContributionSignals + computeContributionRecomputeProposal", () => {
  it("proposes only a routine numeric refresh (no revision needed) when nothing substantive changed", async () => {
    const contribution = await seedContribution({
      mechanismSummary: "A mechanism.",
      noveltyStatement: "A novel claim.",
      limitations: "Some limitations.",
      evidenceIds: [],
    });

    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals);

    expect(proposal.isSubstantive).toBe(false);
    expect(proposal.substantiveReasons).toHaveLength(0);
    // maturityScore/publicationReadiness/recommendedNextActions are the only safe fields.
    expect(Object.keys(proposal.proposedFields).sort()).toEqual(
      ["maturityScore", "publicationReadiness", "recommendedNextActions"].sort(),
    );
  });

  it("flags a real contradiction (conflicting validation outcomes) as substantive, requiring review", async () => {
    const contribution = await seedContribution();
    await db.insert(validationRecordsTable).values([
      { id: newId("val"), contributionId: contribution.id, method: "runtime_test", result: "Test confirmed the mechanism works." },
      { id: newId("val"), contributionId: contribution.id, method: "expert_review", result: "Reviewer says results contradict the claim." },
    ]);

    const signals = await collectContributionSignals(contribution);
    expect(signals.contradictionIndicators.length).toBeGreaterThan(0);

    const proposal = await computeContributionRecomputeProposal(contribution, signals);
    expect(proposal.isSubstantive).toBe(true);
    expect(proposal.substantiveReasons.some((r) => r.includes("contradiction"))).toBe(true);
  });

  it("flags weakened evidence on an already-canonical contribution as substantive", async () => {
    const contribution = await seedContribution({ reviewStatus: "canonical" });
    await db.insert(evidenceAssessmentsTable).values({
      id: newId("ea"),
      entityType: "research_contribution",
      entityId: contribution.id,
      status: "WEAK",
      dimensionScores: { relevance: 20 },
      overallScore: 20,
      explanation: "Weak evidence fixture",
    });

    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals);
    expect(proposal.isSubstantive).toBe(true);
    expect(proposal.substantiveReasons.some((r) => r.includes("weakened"))).toBe(true);
  });

  it("flags a linked-invention change (vs the previous snapshot) as substantive", async () => {
    const contribution = await seedContribution();
    await db.insert(contributionInventionLinksTable).values({
      id: newId("cil"),
      contributionId: contribution.id,
      inventionId: newId("inv"),
      role: "supporting",
    });

    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals, {
      previousLinkedInventionIds: [], // it had no links before
    });
    expect(proposal.isSubstantive).toBe(true);
    expect(proposal.substantiveReasons.some((r) => r.includes("Linked invention"))).toBe(true);
  });
});

describe("createContributionRevision / listContributionRevisions", () => {
  it("never mutates the live contribution row, and preserves full previous/proposed snapshots", async () => {
    const contribution = await seedContribution({ maturityScore: 10 });
    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals);

    const revision = await createContributionRevision({
      contribution,
      proposal,
      status: "FOUNDER_REVIEW_REQUIRED",
      createdBy: "test_founder",
    });

    expect(revision.status).toBe("FOUNDER_REVIEW_REQUIRED");
    expect((revision.previousVersion as { maturityScore: number | null }).maturityScore).toBe(10);
    expect((revision.proposedVersion as { maturityScore: number }).maturityScore).toBe(signals.maturityScore);

    const [liveRow] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, contribution.id));
    expect(liveRow.maturityScore).toBe(10); // untouched — the live row was never mutated

    const history = await listContributionRevisions(contribution.id);
    expect(history.map((r) => r.id)).toContain(revision.id);
  });
});
