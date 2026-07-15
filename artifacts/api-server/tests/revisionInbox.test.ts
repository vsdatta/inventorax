import { describe, expect, it, beforeAll } from "vitest";
import { db, researchContributionsTable, publicationCandidatesTable, auditEventsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";
import { seedTestUsers } from "../src/middlewares/testAuth";
import {
  collectContributionSignals,
  computeContributionRecomputeProposal,
  createContributionRevision,
} from "../src/lib/contributionRecompute";
import { computePublicationRedraftProposal, createPublicationRevision } from "../src/lib/publicationRedraft";
import { getAllRevisionInboxItems, applyRevisionInboxFilters, summarizeRevisionInbox } from "../src/lib/revisionInbox";

beforeAll(async () => {
  await seedTestUsers();
});

async function seedContribution(overrides: Partial<typeof researchContributionsTable.$inferInsert> = {}) {
  const [row] = await db
    .insert(researchContributionsTable)
    .values({ id: newId("rc"), title: "Revision inbox fixture", ...overrides })
    .returning();
  return row;
}

async function seedContributionRevision(
  overrides: Partial<typeof researchContributionsTable.$inferInsert> = {},
  status: "DRAFT" | "PROPOSED" | "FOUNDER_REVIEW_REQUIRED" = "FOUNDER_REVIEW_REQUIRED",
) {
  const contribution = await seedContribution(overrides);
  const signals = await collectContributionSignals(contribution);
  const proposal = await computeContributionRecomputeProposal(contribution, signals);
  return createContributionRevision({ contribution, proposal, status, createdBy: "test_founder" });
}

async function seedPublicationRevision(status: "DRAFT" | "PROPOSED" | "FOUNDER_REVIEW_REQUIRED" = "PROPOSED") {
  const contribution = await seedContribution({ reviewStatus: "canonical" });
  const [candidate] = await db
    .insert(publicationCandidatesTable)
    .values({
      id: newId("pub"),
      workingTitle: "Revision inbox publication fixture",
      contributionId: contribution.id,
      publicationType: "technical_report",
      evidenceIds: ["ev_inbox_fixture"],
    })
    .returning();
  const proposal = await computePublicationRedraftProposal(candidate, contribution);
  return createPublicationRevision({ candidate, proposal, status, createdBy: "test_founder" });
}

describe("GET /api/revision-inbox — listing and filters", () => {
  it("requires auth", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).get("/api/revision-inbox");
    expect(res.status).toBe(401);
  });

  it("any authenticated role can read the inbox, including both kinds", async () => {
    const contribRevision = await seedContributionRevision();
    const pubRevision = await seedPublicationRevision();
    const res = await as(app, "test_viewer").get("/api/revision-inbox");
    expect(res.status).toBe(200);
    const ids = res.body.map((i: { id: string }) => i.id);
    expect(ids).toContain(contribRevision.id);
    expect(ids).toContain(pubRevision.id);
    const contribItem = res.body.find((i: { id: string }) => i.id === contribRevision.id);
    expect(contribItem.kind).toBe("contribution");
    const pubItem = res.body.find((i: { id: string }) => i.id === pubRevision.id);
    expect(pubItem.kind).toBe("publication");
  });

  it("filters by status", async () => {
    const draft = await seedContributionRevision({}, "DRAFT");
    const founderReview = await seedContributionRevision({}, "FOUNDER_REVIEW_REQUIRED");
    const res = await as(app, "test_viewer").get("/api/revision-inbox?status=FOUNDER_REVIEW_REQUIRED");
    expect(res.status).toBe(200);
    const ids = res.body.map((i: { id: string }) => i.id);
    expect(ids).toContain(founderReview.id);
    expect(ids).not.toContain(draft.id);
  });

  it("filters by kind", async () => {
    const contribRevision = await seedContributionRevision();
    const pubRevision = await seedPublicationRevision();
    const res = await as(app, "test_viewer").get("/api/revision-inbox?kind=publication");
    expect(res.status).toBe(200);
    const ids = res.body.map((i: { id: string }) => i.id);
    expect(ids).toContain(pubRevision.id);
    expect(ids).not.toContain(contribRevision.id);
  });

  it("orders results by urgency, most urgent first", async () => {
    const items = await getAllRevisionInboxItems();
    for (let i = 1; i < items.length; i++) {
      const order: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
      expect(order[items[i - 1].urgency]).toBeLessThanOrEqual(order[items[i].urgency]);
    }
  });
});

describe("applyRevisionInboxFilters — pure filter logic", () => {
  it("combines contradictionOnly and weakenedEvidenceOnly as independent AND filters", async () => {
    const items = await getAllRevisionInboxItems();
    const filtered = applyRevisionInboxFilters(items, { contradictionOnly: true, weakenedEvidenceOnly: true });
    for (const item of filtered) {
      expect(item.hasContradiction).toBe(true);
      expect(item.hasWeakenedEvidence).toBe(true);
    }
  });

  it("minAgeDays excludes items younger than the threshold", async () => {
    const items = await getAllRevisionInboxItems();
    const filtered = applyRevisionInboxFilters(items, { minAgeDays: 9999 });
    expect(filtered.length).toBe(0);
  });
});

describe("GET /api/revision-inbox/summary", () => {
  it("returns live counts derived from current data, not a stored notification", async () => {
    await seedContributionRevision({}, "FOUNDER_REVIEW_REQUIRED");
    const res = await as(app, "test_contributor").get("/api/revision-inbox/summary");
    expect(res.status).toBe(200);
    expect(res.body.totalPending).toBeGreaterThan(0);
    const items = await getAllRevisionInboxItems();
    expect(res.body.totalPending).toBe(summarizeRevisionInbox(items).totalPending);
  });
});

describe("POST /api/revision-inbox/bulk-reject — authorization + partial success", () => {
  it("FOUNDER can bulk reject a mix of contribution and publication revisions", async () => {
    const contribRevision = await seedContributionRevision();
    const pubRevision = await seedPublicationRevision();
    const res = await as(app, "test_founder").post("/api/revision-inbox/bulk-reject").send({
      items: [
        { id: contribRevision.id, kind: "contribution" },
        { id: pubRevision.id, kind: "publication" },
      ],
      reviewNotes: "bulk rejected in test",
    });
    expect(res.status).toBe(200);
    expect(res.body.succeeded).toBe(2);
    expect(res.body.failed).toBe(0);

    const [afterContrib] = await db
      .select()
      .from(researchContributionsTable)
      .where(eq(researchContributionsTable.id, contribRevision.contributionId));
    expect(afterContrib).toBeDefined();
  });

  it("VIEWER cannot reject anything via bulk reject — every item fails with a clear reason", async () => {
    const contribRevision = await seedContributionRevision();
    const res = await as(app, "test_viewer").post("/api/revision-inbox/bulk-reject").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
    });
    expect(res.status).toBe(200);
    expect(res.body.succeeded).toBe(0);
    expect(res.body.failed).toBe(1);
    expect(res.body.outcomes[0].ok).toBe(false);
  });

  it("mixed batch partially succeeds for ACADEMIC_REVIEWER (publication ok, contribution rejected)", async () => {
    const contribRevision = await seedContributionRevision();
    const pubRevision = await seedPublicationRevision();
    const res = await as(app, "test_academic_reviewer").post("/api/revision-inbox/bulk-reject").send({
      items: [
        { id: contribRevision.id, kind: "contribution" },
        { id: pubRevision.id, kind: "publication" },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.succeeded).toBe(1);
    expect(res.body.failed).toBe(1);
    const pubOutcome = res.body.outcomes.find((o: { kind: string }) => o.kind === "publication");
    const contribOutcome = res.body.outcomes.find((o: { kind: string }) => o.kind === "contribution");
    expect(pubOutcome.ok).toBe(true);
    expect(contribOutcome.ok).toBe(false);
  });

  it("records one audit event per successfully rejected item", async () => {
    const contribRevision = await seedContributionRevision();
    await as(app, "test_founder").post("/api/revision-inbox/bulk-reject").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
    });
    const events = await db
      .select()
      .from(auditEventsTable)
      .where(eq(auditEventsTable.entityId, contribRevision.id));
    expect(events.some((e) => e.action.includes("reject"))).toBe(true);
  });

  it("requires auth entirely", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).post("/api/revision-inbox/bulk-reject").send({ items: [] });
    expect(res.status).toBe(401);
  });
});

describe("POST /api/revision-inbox/bulk-assign — ADMIN/FOUNDER only", () => {
  it("ADMIN can bulk assign a reviewer", async () => {
    const contribRevision = await seedContributionRevision();
    const pubRevision = await seedPublicationRevision();
    const res = await as(app, "test_admin").post("/api/revision-inbox/bulk-assign").send({
      items: [
        { id: contribRevision.id, kind: "contribution" },
        { id: pubRevision.id, kind: "publication" },
      ],
      assignee: "reviewer@example.com",
    });
    expect(res.status).toBe(200);
    expect(res.body.succeeded).toBe(2);

    const listRes = await as(app, "test_viewer").get("/api/revision-inbox");
    const item = listRes.body.find((i: { id: string }) => i.id === contribRevision.id);
    expect(item.assignedReviewer).toBe("reviewer@example.com");
  });

  it("FOUNDER can bulk assign (implicit apex role)", async () => {
    const contribRevision = await seedContributionRevision();
    const res = await as(app, "test_founder").post("/api/revision-inbox/bulk-assign").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
      assignee: "founder-assigned@example.com",
    });
    expect(res.status).toBe(200);
    expect(res.body.succeeded).toBe(1);
  });

  it("ACADEMIC_REVIEWER cannot bulk assign", async () => {
    const contribRevision = await seedContributionRevision();
    const res = await as(app, "test_academic_reviewer").post("/api/revision-inbox/bulk-assign").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
      assignee: "x@example.com",
    });
    expect(res.status).toBe(403);
  });

  it("does not gate approve/reject authorization — assignment is advisory only", async () => {
    const contribRevision = await seedContributionRevision();
    await as(app, "test_admin").post("/api/revision-inbox/bulk-assign").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
      assignee: "reviewer@example.com",
    });
    // The assigned reviewer (ADMIN) still cannot approve a contribution revision — FOUNDER-only.
    const approveRes = await as(app, "test_admin").post(`/api/contribution-revisions/${contribRevision.id}/approve`);
    expect(approveRes.status).toBe(403);
  });
});

describe("POST /api/revision-inbox/bulk-mark-reviewed — leaves status untouched", () => {
  it("RESEARCH_REVIEWER can mark reviewed without changing status", async () => {
    const contribRevision = await seedContributionRevision();
    const res = await as(app, "test_research_reviewer").post("/api/revision-inbox/bulk-mark-reviewed").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
      reviewNotes: "looked at it, deferring decision",
    });
    expect(res.status).toBe(200);
    expect(res.body.succeeded).toBe(1);

    const listRes = await as(app, "test_viewer").get("/api/revision-inbox");
    const item = listRes.body.find((i: { id: string }) => i.id === contribRevision.id);
    expect(item.status).toBe("FOUNDER_REVIEW_REQUIRED");
    expect(item.reviewNotes).toBe("looked at it, deferring decision");
    expect(item.reviewedBy).toBe("test_research_reviewer");
  });

  it("VIEWER and CONTRIBUTOR cannot mark reviewed", async () => {
    const contribRevision = await seedContributionRevision();
    const resViewer = await as(app, "test_viewer").post("/api/revision-inbox/bulk-mark-reviewed").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
    });
    expect(resViewer.status).toBe(403);
    const resContributor = await as(app, "test_contributor").post("/api/revision-inbox/bulk-mark-reviewed").send({
      items: [{ id: contribRevision.id, kind: "contribution" }],
    });
    expect(resContributor.status).toBe(403);
  });
});

describe("Empty inbox", () => {
  it("summarize returns all-zero counts for an empty item list", () => {
    const summary = summarizeRevisionInbox([]);
    expect(summary.totalPending).toBe(0);
    expect(summary.contradictions).toBe(0);
    expect(summary.weakenedEvidence).toBe(0);
    expect(summary.overdue).toBe(0);
  });
});

describe("Export scopes for the revision inbox", () => {
  it("generates each of the 6 new export scopes without error, across formats", async () => {
    await seedContributionRevision();
    const scopes = [
      "revision_inbox_summary",
      "pending_contribution_revisions",
      "pending_publication_revisions",
      "contradiction_review",
      "weakened_evidence_report",
      "revision_decision_audit",
    ];
    for (const scope of scopes) {
      const res = await as(app, "test_founder").post("/api/exports").send({ exportType: "json", scope });
      expect(res.status).toBe(201);
      expect(res.body.status).not.toBe("failed");
    }
  });

  it("generates the revision inbox summary as a DOCX report", async () => {
    const res = await as(app, "test_founder")
      .post("/api/exports/docx")
      .send({ reportType: "revision_inbox_summary" });
    expect(res.status).toBe(201);
    expect(res.body.status).not.toBe("failed");
  });
});
