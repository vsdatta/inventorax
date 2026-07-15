import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  portfoliosTable,
  inventionCandidatesTable,
  inventionsTable,
  reviewDecisionsTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as, uploadTestObject } from "./helpers";
import app from "../src/app";

// Milestone F3: the reconciliation dashboard's aggregation endpoint must
// report real, live counts per portfolio — including portfolios with zero
// imports, which should still appear with an "awaiting source" next action
// rather than being hidden.

async function seedPortfolio(overrides: Partial<typeof portfoliosTable.$inferInsert> = {}) {
  const id = newId("pf");
  const [portfolio] = await db
    .insert(portfoliosTable)
    .values({
      id,
      name: `Recon Test Portfolio ${id}`,
      declaredCount: 5,
      declaredCountConfirmed: true,
      ...overrides,
    })
    .returning();
  return portfolio!;
}

describe("portfolio reconciliation dashboard", () => {
  it("reports correct counts and next action for a portfolio with imports and one with zero imports", async () => {
    const emptyPortfolio = await seedPortfolio({ name: `Empty Portfolio ${newId("pf")}`, declaredCount: 10 });
    const activePortfolio = await seedPortfolio({ name: `Active Portfolio ${newId("pf")}`, declaredCount: 3 });

    const csv = [
      "originalId,title,mechanism",
      "INV-001,Self-tuning valve controller,Adjusts flow via closed-loop feedback",
      "INV-002,Redundant sensor array,Cross-validates readings across three sensors",
      "INV-003,Passive heat exchanger,Uses phase-change material",
    ].join("\n");
    const objectPath = await uploadTestObject(Buffer.from(csv, "utf-8"), "text/csv");
    const importRes = await as(app, "test_contributor")
      .post(`/api/portfolios/${activePortfolio.id}/registry-import`)
      .send({ objectPath, filename: "active-registry.csv" });
    expect(importRes.status).toBe(200);
    const [c1, c2, c3] = importRes.body.imported;

    // Approve one (becomes a unique invention, not yet verified).
    const approveRes = await as(app, "test_admin")
      .post(`/api/candidates/${c1.id}/review`)
      .send({ action: "approve" });
    expect(approveRes.status).toBe(200);
    const [invention1] = await db
      .select()
      .from(inventionsTable)
      .where(eq(inventionsTable.createdFromCandidateId, c1.id));

    // Verify that invention.
    await db.update(inventionsTable).set({ status: "VERIFIED" }).where(eq(inventionsTable.id, invention1!.id));

    // Mark another as a duplicate of an existing invention.
    await as(app, "test_admin").post(`/api/candidates/${c2.id}/review`).send({ action: "duplicate" });

    // Leave c3 pending.

    const dashRes = await as(app, "test_founder").get("/api/portfolios/reconciliation");
    expect(dashRes.status).toBe(200);
    const byId = new Map(dashRes.body.portfolios.map((p: { id: string }) => [p.id, p]));

    const empty = byId.get(emptyPortfolio.id) as any;
    expect(empty).toBeDefined();
    expect(empty.importedCount).toBe(0);
    expect(empty.pendingCount).toBe(0);
    expect(empty.uniqueCount).toBe(0);
    expect(empty.verifiedCount).toBe(0);
    expect(empty.duplicateCount).toBe(0);
    expect(empty.nextAction).toBe("awaiting source");
    expect(empty.confidence).toBe("low");

    const active = byId.get(activePortfolio.id) as any;
    expect(active).toBeDefined();
    expect(active.importedCount).toBe(3);
    expect(active.pendingCount).toBe(1); // c3
    expect(active.duplicateCount).toBe(1); // c2
    expect(active.uniqueCount).toBe(1); // c1 -> invention1
    expect(active.verifiedCount).toBe(1); // invention1 verified
    // pending row still outstanding, so next action reflects the pending review, not "reconciled"
    expect(active.nextAction).toBe("1 candidate pending review");
    expect(active.confidence).toBe("high"); // importedCount(3) >= declaredCount(3)

    // Cleanup.
    await db.delete(inventionsTable).where(eq(inventionsTable.id, invention1!.id));
    await db.delete(reviewDecisionsTable).where(eq(reviewDecisionsTable.targetId, c1.id));
    await db.delete(reviewDecisionsTable).where(eq(reviewDecisionsTable.targetId, c2.id));
    for (const c of [c1, c2, c3]) {
      await db.delete(inventionCandidatesTable).where(eq(inventionCandidatesTable.id, c.id));
    }
    await db.delete(portfoliosTable).where(eq(portfoliosTable.id, emptyPortfolio.id));
    await db.delete(portfoliosTable).where(eq(portfoliosTable.id, activePortfolio.id));
  });
});
