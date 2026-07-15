import { describe, expect, it } from "vitest";
import {
  db,
  inventionsTable,
  evidenceItemsTable,
  publicationCandidatesTable,
  dissertationPlansTable,
} from "@workspace/db";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for Task 82 ("Stop the DOCX report dropdown from
// downloading full lists just to build its picker"). The Exports page used
// to fetch every invention, publication candidate, and dissertation plan
// (plus every evidence item) unconditionally on load just to populate the
// DOCX scope-picker dropdowns and evidence emptiness checks. GET
// /docx-scope-options/:reportType now returns only the minimal
// {id,label,isEmpty} fields needed for the picker, and only for the
// currently selected report type.

describe("GET /docx-scope-options/:reportType", () => {
  it("returns 400 for a report type that has no scope picker", async () => {
    const res = await as(app, "test_founder").get(
      "/api/docx-scope-options/timeline_report",
    );
    expect(res.status).toBe(400);
  });

  it("invention_disclosure/evidence_report options mirror the inventions table and flag inventions with no evidence", async () => {
    const inventions = await db.select().from(inventionsTable);
    const evidence = await db.select().from(evidenceItemsTable);
    const evidenceCountByInvention = new Map<string, number>();
    for (const item of evidence) {
      evidenceCountByInvention.set(
        item.inventionId,
        (evidenceCountByInvention.get(item.inventionId) ?? 0) + 1,
      );
    }

    for (const reportType of ["invention_disclosure", "evidence_report"]) {
      const res = await as(app, "test_founder").get(
        `/api/docx-scope-options/${reportType}`,
      );
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(inventions.length);
      for (const option of res.body as { id: string; label: string; isEmpty: boolean }[]) {
        const invention = inventions.find((inv) => inv.id === option.id);
        expect(invention).toBeDefined();
        expect(option.label).toBe(invention?.title);
        const hasEvidence = (evidenceCountByInvention.get(option.id) ?? 0) > 0;
        expect(option.isEmpty).toBe(!hasEvidence);
      }
    }
  });

  it("publication_plan options are empty iff there is no abstract draft or missing-work note", async () => {
    const candidates = await db.select().from(publicationCandidatesTable);
    const res = await as(app, "test_founder").get(
      "/api/docx-scope-options/publication_plan",
    );
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(candidates.length);
    for (const option of res.body as { id: string; label: string; isEmpty: boolean }[]) {
      const candidate = candidates.find((c) => c.id === option.id);
      expect(candidate).toBeDefined();
      expect(option.label).toBe(candidate?.workingTitle);
      expect(option.isEmpty).toBe(!candidate?.abstractDraft && !candidate?.missingWork);
    }
  });

  it("dissertation_plan options are empty iff the plan has no chapters", async () => {
    const plans = await db.select().from(dissertationPlansTable);
    const res = await as(app, "test_founder").get(
      "/api/docx-scope-options/dissertation_plan",
    );
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(plans.length);
    for (const option of res.body as { id: string; label: string; isEmpty: boolean }[]) {
      const plan = plans.find((p) => p.id === option.id);
      expect(plan).toBeDefined();
      const chapters = Array.isArray(plan?.chapters) ? (plan?.chapters as unknown[]) : [];
      expect(option.isEmpty).toBe(chapters.length === 0);
    }
  });
});
