import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  researchContributionsTable,
  publicationCandidatesTable,
  contributionInventionLinksTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import {
  computePublicationRedraftProposal,
  createPublicationRevision,
  listPublicationRevisions,
} from "../src/lib/publicationRedraft";

async function seedContribution(overrides: Partial<typeof researchContributionsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(researchContributionsTable)
    .values({ id: newId("rc"), title: "Redraft fixture contribution", reviewStatus: "canonical", ...overrides })
    .returning();
  return row;
}

async function seedCandidate(contributionId: string, overrides: Partial<typeof publicationCandidatesTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(publicationCandidatesTable)
    .values({
      id: newId("pub"),
      workingTitle: "Redraft fixture candidate",
      contributionId,
      publicationType: "technical_report",
      ...overrides,
    })
    .returning();
  return row;
}

describe("computePublicationRedraftProposal", () => {
  it("proposes only a routine readiness/citation refresh when support hasn't changed", async () => {
    const contribution = await seedContribution({ evidenceIds: [] });
    const candidate = await seedCandidate(contribution.id, { supportingInventionIds: [], evidenceIds: [] });

    const proposal = await computePublicationRedraftProposal(candidate, contribution);
    expect(proposal.removedSupport).toHaveLength(0);
    expect(proposal.newSupport).toHaveLength(0);
  });

  it("flags removed support (evidence dropped from the backing contribution) with a non-empty removedSupport list", async () => {
    const contribution = await seedContribution({ evidenceIds: [] });
    const candidate = await seedCandidate(contribution.id, {
      supportingInventionIds: [],
      evidenceIds: ["ev_stale_1"],
    });

    const proposal = await computePublicationRedraftProposal(candidate, contribution);
    expect(proposal.removedSupport.length).toBeGreaterThan(0);
    expect(proposal.changedFields).toContain("evidenceIds");
  });

  it("flags new support (a freshly-linked invention) with a non-empty newSupport list", async () => {
    const contribution = await seedContribution();
    const inventionId = newId("inv");
    await db.insert(contributionInventionLinksTable).values({
      id: newId("cil"),
      contributionId: contribution.id,
      inventionId,
      role: "supporting",
    });
    const candidate = await seedCandidate(contribution.id, { supportingInventionIds: [] });

    const proposal = await computePublicationRedraftProposal(candidate, contribution);
    expect(proposal.newSupport.some((s) => s.includes(inventionId))).toBe(true);
    expect(proposal.changedInventionIds).toContain(inventionId);
  });
});

describe("createPublicationRevision / listPublicationRevisions", () => {
  it("never mutates the live publication_candidates row", async () => {
    const contribution = await seedContribution();
    const candidate = await seedCandidate(contribution.id, { readinessScore: 5 });
    const proposal = await computePublicationRedraftProposal(candidate, contribution);

    const revision = await createPublicationRevision({
      candidate,
      proposal,
      status: "PROPOSED",
      createdBy: "test_founder",
    });

    const [liveRow] = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.id, candidate.id));
    expect(liveRow.readinessScore).toBe(5); // untouched

    const history = await listPublicationRevisions(candidate.id);
    expect(history.map((r) => r.id)).toContain(revision.id);
  });
});
