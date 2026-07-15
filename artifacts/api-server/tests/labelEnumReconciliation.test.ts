import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, inventionsTable, PATENT_LABELS, COMPARISON_CLASSIFICATIONS } from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for reconciling `inventionsTable.patentLabel` (the
// candidate/patent-support label enum) and `inventionComparisonsTable.
// classification` against the release requirements' exact allowed-values
// lists. See docs/RELEASE_1_DEDUPED_BACKLOG.md (E1) and the master prompt's
// "Allowed candidate labels" / duplicate-classification sections.

const REQUIRED_CANDIDATE_LABELS_LOWERCASE = [
  "invention_candidate", // POTENTIAL_INVENTION_CANDIDATE
  "possible_improvement", // POSSIBLE_IMPROVEMENT
  "possible_variation", // POSSIBLE_VARIATION
  "possible_subcomponent", // POSSIBLE_SUBCOMPONENT
  "possible_parent_child_relationship", // POSSIBLE_PARENT_CHILD_RELATIONSHIP
  "requires_prior_art_review", // REQUIRES_PRIOR_ART_REVIEW
  "requires_patent_counsel", // REQUIRES_PATENT_COUNSEL
  "insufficient_evidence", // INSUFFICIENT_EVIDENCE
];

const REQUIRED_COMPARISON_CLASSIFICATIONS = [
  "EXACT_DUPLICATE",
  "NEAR_DUPLICATE",
  "VARIATION",
  "IMPROVEMENT",
  "SUBCOMPONENT",
  "PARENT_CHILD",
  "DISTINCT",
  "INSUFFICIENT_EVIDENCE",
];

describe("candidate/comparison label enum reconciliation", () => {
  it("PATENT_LABELS covers every value from the release requirements' allowed candidate labels", () => {
    for (const label of REQUIRED_CANDIDATE_LABELS_LOWERCASE) {
      expect(PATENT_LABELS).toContain(label);
    }
  });

  it("COMPARISON_CLASSIFICATIONS already covers the full duplicate/family classification list (no gap)", () => {
    for (const classification of REQUIRED_COMPARISON_CLASSIFICATIONS) {
      expect(COMPARISON_CLASSIFICATIONS).toContain(classification);
    }
  });

  it("round-trips a newly added patent label through the invention update API", async () => {
    const [inv] = await db
      .insert(inventionsTable)
      .values({
        id: newId("inv"),
        title: "Label reconciliation fixture",
        description: "Fixture invention for enum round-trip test",
        status: "DECLARED_UNVERIFIED",
        patentLabel: "none",
        aiAssistanceUsed: "unknown",
      })
      .returning();

    for (const label of ["possible_subcomponent", "possible_parent_child_relationship", "insufficient_evidence"]) {
      const res = await as(app, "test_admin")
        .patch(`/api/inventions/${inv!.id}`)
        .send({ patentLabel: label });
      expect(res.status).toBe(200);
      expect(res.body.patentLabel).toBe(label);

      const get = await as(app, "test_founder").get(`/api/inventions/${inv!.id}`);
      expect(get.status).toBe(200);
      expect(get.body.patentLabel).toBe(label);
    }

    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv!.id));
  });

  it("rejects a patent label not in the enum, confirming validation stays strict after expansion", async () => {
    const [inv] = await db
      .insert(inventionsTable)
      .values({
        id: newId("inv"),
        title: "Label reconciliation validation fixture",
        description: "Fixture invention for enum validation test",
        status: "DECLARED_UNVERIFIED",
        patentLabel: "none",
        aiAssistanceUsed: "unknown",
      })
      .returning();

    const res = await as(app, "test_admin")
      .patch(`/api/inventions/${inv!.id}`)
      .send({ patentLabel: "not_a_real_label" });
    expect(res.status).toBe(400);

    await db.delete(inventionsTable).where(eq(inventionsTable.id, inv!.id));
  });
});
