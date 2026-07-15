import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  researchContributionsTable,
  publicationCandidatesTable,
  researchDecisionsTable,
} from "@workspace/db";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for the auto-cascade that fires the moment a founder
// approves a research contribution: a publication candidate must appear
// without a separate manual "generate publication candidate" call, and the
// cascade must never produce a duplicate candidate for the same
// contribution no matter how many times it's invoked.

async function createContribution(title: string) {
  const res = await as(app, "test_founder").post("/api/research-contributions").send({
    title,
    mechanismSummary: "A mechanism summary for cascade testing.",
    noveltyStatement: "Novel for testing purposes.",
  });
  expect(res.status).toBe(201);
  return res.body;
}

describe("auto-generated publication candidates on contribution approval", () => {
  it("creates a publication candidate automatically when a contribution is approved", async () => {
    const contribution = await createContribution("Cascade auto-publication fixture");

    const noCandidateYet = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.contributionId, contribution.id));
    expect(noCandidateYet).toHaveLength(0);

    const approve = await as(app, "test_founder")
      .patch(`/api/research-contributions/${contribution.id}`)
      .send({ action: "approve" });
    expect(approve.status).toBe(200);
    expect(approve.body.reviewStatus).toBe("canonical");

    const candidates = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.contributionId, contribution.id));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].workingTitle).toBe(contribution.title);

    await db.delete(publicationCandidatesTable).where(eq(publicationCandidatesTable.contributionId, contribution.id));
    await db.delete(researchDecisionsTable).where(eq(researchDecisionsTable.entityId, contribution.id));
    await db.delete(researchContributionsTable).where(eq(researchContributionsTable.id, contribution.id));
  });

  it("never creates a second candidate for the same contribution, even if approved-state is reached again", async () => {
    const contribution = await createContribution("Cascade idempotency fixture");

    const first = await as(app, "test_founder")
      .patch(`/api/research-contributions/${contribution.id}`)
      .send({ action: "approve" });
    expect(first.status).toBe(200);

    // A later edit that leaves reviewStatus at "canonical" re-runs the same
    // approve branch server-side is not possible via `action: "edit"`, so
    // instead simulate the realistic repeat case directly: the manual
    // endpoint being called after the cascade already created one.
    const manualAttempt = await as(app, "test_founder")
      .post("/api/publication-candidates")
      .send({ contributionId: contribution.id, workingTitle: "Should not duplicate", publicationType: "technical_report" });
    expect(manualAttempt.status).toBe(200); // idempotent: returns the existing row, not 201

    const candidates = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.contributionId, contribution.id));
    expect(candidates).toHaveLength(1);

    await db.delete(publicationCandidatesTable).where(eq(publicationCandidatesTable.contributionId, contribution.id));
    await db.delete(researchDecisionsTable).where(eq(researchDecisionsTable.entityId, contribution.id));
    await db.delete(researchContributionsTable).where(eq(researchContributionsTable.id, contribution.id));
  });

  it("does not generate a candidate for a rejected contribution", async () => {
    const contribution = await createContribution("Cascade rejection fixture");

    const reject = await as(app, "test_founder")
      .patch(`/api/research-contributions/${contribution.id}`)
      .send({ action: "reject" });
    expect(reject.status).toBe(200);
    expect(reject.body.reviewStatus).toBe("rejected");

    const candidates = await db
      .select()
      .from(publicationCandidatesTable)
      .where(eq(publicationCandidatesTable.contributionId, contribution.id));
    expect(candidates).toHaveLength(0);

    await db.delete(researchDecisionsTable).where(eq(researchDecisionsTable.entityId, contribution.id));
    await db.delete(researchContributionsTable).where(eq(researchContributionsTable.id, contribution.id));
  });
});
