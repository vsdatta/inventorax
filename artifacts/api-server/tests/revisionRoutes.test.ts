import { describe, expect, it } from "vitest";
import { db, researchContributionsTable, publicationCandidatesTable } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";
import {
  collectContributionSignals,
  computeContributionRecomputeProposal,
  createContributionRevision,
} from "../src/lib/contributionRecompute";
import { computePublicationRedraftProposal, createPublicationRevision } from "../src/lib/publicationRedraft";

async function seedContribution(overrides: Partial<typeof researchContributionsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(researchContributionsTable)
    .values({ id: newId("rc"), title: "Revision route fixture", ...overrides })
    .returning();
  return row;
}

async function seedContributionRevision() {
  const contribution = await seedContribution();
  const signals = await collectContributionSignals(contribution);
  const proposal = await computeContributionRecomputeProposal(contribution, signals);
  return createContributionRevision({
    contribution,
    proposal,
    status: "FOUNDER_REVIEW_REQUIRED",
    createdBy: "test_founder",
  });
}

async function seedPublicationRevision() {
  const contribution = await seedContribution({ reviewStatus: "canonical" });
  const [candidate] = await db
    .insert(publicationCandidatesTable)
    .values({
      id: newId("pub"),
      workingTitle: "Revision route publication fixture",
      contributionId: contribution.id,
      publicationType: "technical_report",
      evidenceIds: ["ev_route_fixture"],
    })
    .returning();
  const proposal = await computePublicationRedraftProposal(candidate, contribution);
  return createPublicationRevision({ candidate, proposal, status: "PROPOSED", createdBy: "test_founder" });
}

describe("Contribution revision routes — authorization boundaries", () => {
  it("VIEWER can list a contribution's revisions (read-only)", async () => {
    const revision = await seedContributionRevision();
    const res = await as(app, "test_viewer").get(`/api/research-contributions/${revision.contributionId}/revisions`);
    expect(res.status).toBe(200);
    expect(res.body.map((r: { id: string }) => r.id)).toContain(revision.id);
  });

  it("VIEWER cannot approve a contribution revision", async () => {
    const revision = await seedContributionRevision();
    const res = await as(app, "test_viewer").post(`/api/contribution-revisions/${revision.id}/approve`);
    expect(res.status).toBe(403);
  });

  it("ACADEMIC_REVIEWER cannot approve a contribution revision (FOUNDER-only action)", async () => {
    const revision = await seedContributionRevision();
    const res = await as(app, "test_academic_reviewer").post(`/api/contribution-revisions/${revision.id}/approve`);
    expect(res.status).toBe(403);
  });

  it("ADMIN cannot silently approve a contribution revision", async () => {
    const revision = await seedContributionRevision();
    const res = await as(app, "test_admin").post(`/api/contribution-revisions/${revision.id}/approve`);
    expect(res.status).toBe(403);
  });

  it("FOUNDER can approve a contribution revision", async () => {
    const revision = await seedContributionRevision();
    const res = await as(app, "test_founder").post(`/api/contribution-revisions/${revision.id}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("APPROVED");
  });
});

describe("Publication revision routes — authorization boundaries", () => {
  it("VIEWER can list a publication candidate's revisions (read-only)", async () => {
    const revision = await seedPublicationRevision();
    const res = await as(app, "test_viewer").get(`/api/publication-candidates/${revision.publicationCandidateId}/revisions`);
    expect(res.status).toBe(200);
    expect(res.body.map((r: { id: string }) => r.id)).toContain(revision.id);
  });

  it("ACADEMIC_REVIEWER can reject a proposed publication redraft", async () => {
    const revision = await seedPublicationRevision();
    const res = await as(app, "test_academic_reviewer").post(`/api/publication-revisions/${revision.id}/reject`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("REJECTED");
  });

  it("ACADEMIC_REVIEWER cannot approve a publication redraft (publication.approve is FOUNDER-only)", async () => {
    const revision = await seedPublicationRevision();
    const res = await as(app, "test_academic_reviewer").post(`/api/publication-revisions/${revision.id}/approve`);
    expect(res.status).toBe(403);
  });

  it("FOUNDER can approve a publication redraft", async () => {
    const revision = await seedPublicationRevision();
    const res = await as(app, "test_founder").post(`/api/publication-revisions/${revision.id}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("APPROVED");
  });

  it("requires auth entirely for approve", async () => {
    const { default: request } = await import("supertest");
    const revision = await seedPublicationRevision();
    const res = await request(app).post(`/api/publication-revisions/${revision.id}/approve`);
    expect(res.status).toBe(401);
  });
});
