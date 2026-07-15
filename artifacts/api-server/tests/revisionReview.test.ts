import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, researchContributionsTable, publicationCandidatesTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import {
  collectContributionSignals,
  computeContributionRecomputeProposal,
  createContributionRevision,
} from "../src/lib/contributionRecompute";
import { computePublicationRedraftProposal, createPublicationRevision } from "../src/lib/publicationRedraft";
import {
  approveContributionRevision,
  rejectContributionRevision,
  restoreContributionRevision,
  approvePublicationRevision,
  restorePublicationRevision,
} from "../src/lib/revisionReview";

async function seedContribution(overrides: Partial<typeof researchContributionsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(researchContributionsTable)
    .values({ id: newId("rc"), title: "Revision review fixture", ...overrides })
    .returning();
  return row;
}

describe("approveContributionRevision / restoreContributionRevision", () => {
  it("approve copies exactly the changed fields onto the live row; restore reverts them exactly", async () => {
    const contribution = await seedContribution({ maturityScore: 5, publicationReadiness: "not_ready" });
    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals);
    const revision = await createContributionRevision({
      contribution,
      proposal,
      status: "FOUNDER_REVIEW_REQUIRED",
      createdBy: "test_founder",
    });

    const approved = await approveContributionRevision(revision.id, { actorUserId: "test_founder" });
    expect(approved.status).toBe("APPROVED");

    const [afterApprove] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, contribution.id));
    expect(afterApprove.maturityScore).toBe(signals.maturityScore);
    expect(afterApprove.maturityScore).not.toBe(5);

    const restored = await restoreContributionRevision(revision.id, { actorUserId: "test_founder" });
    expect(restored.status).toBe("SUPERSEDED");

    const [afterRestore] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, contribution.id));
    expect(afterRestore.maturityScore).toBe(5); // exactly reverted, not re-derived
  });

  it("rejecting a revision never touches the live row", async () => {
    const contribution = await seedContribution({ maturityScore: 7 });
    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals);
    const revision = await createContributionRevision({
      contribution,
      proposal,
      status: "FOUNDER_REVIEW_REQUIRED",
      createdBy: "test_founder",
    });

    const rejected = await rejectContributionRevision(revision.id, { actorUserId: "test_founder", reviewNotes: "not accurate" });
    expect(rejected.status).toBe("REJECTED");

    const [row] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, contribution.id));
    expect(row.maturityScore).toBe(7);
  });

  it("refuses to approve an already-rejected revision", async () => {
    const contribution = await seedContribution();
    const signals = await collectContributionSignals(contribution);
    const proposal = await computeContributionRecomputeProposal(contribution, signals);
    const revision = await createContributionRevision({
      contribution,
      proposal,
      status: "FOUNDER_REVIEW_REQUIRED",
      createdBy: "test_founder",
    });
    await rejectContributionRevision(revision.id, { actorUserId: "test_founder" });
    await expect(approveContributionRevision(revision.id, { actorUserId: "test_founder" })).rejects.toThrow();
  });
});

describe("approvePublicationRevision / restorePublicationRevision", () => {
  it("approve copies changed fields onto the live candidate; restore reverts exactly", async () => {
    const contribution = await seedContribution({ reviewStatus: "canonical" });
    const [candidate] = await db
      .insert(publicationCandidatesTable)
      .values({
        id: newId("pub"),
        workingTitle: "Revision review publication fixture",
        contributionId: contribution.id,
        publicationType: "technical_report",
        readinessScore: 1,
        evidenceIds: ["ev_old"],
      })
      .returning();

    const proposal = await computePublicationRedraftProposal(candidate, contribution);
    const revision = await createPublicationRevision({
      candidate,
      proposal,
      status: "PROPOSED",
      createdBy: "test_founder",
    });

    const approved = await approvePublicationRevision(revision.id, { actorUserId: "test_founder" });
    expect(approved.status).toBe("APPROVED");

    const [afterApprove] = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.id, candidate.id));
    expect(afterApprove.readinessScore).not.toBe(1);

    const restored = await restorePublicationRevision(revision.id, { actorUserId: "test_founder" });
    expect(restored.status).toBe("SUPERSEDED");

    const [afterRestore] = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.id, candidate.id));
    expect(afterRestore.readinessScore).toBe(1);
  });
});
