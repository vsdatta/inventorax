import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  db,
  inventionsTable,
  evidenceItemsTable,
  sourcesTable,
  commercializationReadinessTable,
} from "@workspace/db";
import { newId } from "../src/lib/ids";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for POST /api/commercialization-readiness/compute-stale.
// The endpoint must recompute exactly the inventions whose score has gone
// stale — never an invention that was never scored (that's not "stale", it's
// "never computed" and stays that way until someone explicitly computes it),
// never one that is already up to date, and never the same invention twice
// in a single pass. checkedCount/updatedCount must reflect exactly what
// happened so a founder can trust the summary without inspecting every row.

async function seedInvention(opts: { title: string }) {
  const [inv] = await db
    .insert(inventionsTable)
    .values({
      id: newId("inv"),
      title: opts.title,
      description: "Bulk-recompute regression fixture",
      status: "VERIFIED",
      familyId: null,
      patentLabel: "none",
      inventorshipDisclosure: null,
      aiAssistanceUsed: "unknown",
      aiAssistanceNotes: null,
      createdFromCandidateId: null,
      lockedAt: null,
    })
    .returning();
  return inv;
}

async function seedSource() {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      id: newId("src"),
      uploadedBy: "test_contributor",
      origin: "upload",
      filename: "bulk-recompute-fixture.txt",
      mimeType: "text/plain",
      sizeBytes: 10,
      sha256: `sha_${newId("h")}`,
      objectPath: "/objects/bulk-recompute-fixture.txt",
      sourceType: "document",
      retentionMode: "retained",
    })
    .returning();
  return source;
}

/**
 * The endpoint paginates a fixed-size batch (default limit 50, ordered by
 * id) per call — in the shared dev DB, which accumulates invention fixtures
 * across every session that has ever run this suite, a single unpaginated
 * call can silently miss this test's own fixture if its (random) id doesn't
 * sort into the first page. Sweep every page (as a real caller/UI would)
 * so this test's assertions don't depend on how large the dev DB has grown.
 */
async function sweepAllStale() {
  let offset = 0;
  let hasMore = true;
  let updatedCount = 0;
  let checkedCount = 0;
  const results: Array<{ inventionId: string; computedAt: string }> = [];
  while (hasMore) {
    const res = await as(app, "test_founder").post(
      `/api/commercialization-readiness/compute-stale?limit=200&offset=${offset}`,
    );
    expect(res.status).toBe(200);
    updatedCount += res.body.updatedCount;
    checkedCount += res.body.checkedCount;
    results.push(...res.body.results);
    hasMore = res.body.hasMore;
    offset = res.body.nextOffset ?? offset;
  }
  return { updatedCount, checkedCount, results };
}

describe("POST /api/commercialization-readiness/compute-stale", () => {
  it("requires auth", async () => {
    const { default: request } = await import("supertest");
    const res = await request(app).post("/api/commercialization-readiness/compute-stale");
    expect(res.status).toBe(401);
  });

  it("recomputes only the stale invention, leaving never-scored and up-to-date ones untouched", async () => {
    // Flush any pre-existing staleness in the shared dev DB so the counts we
    // assert below are deterministic and attributable to this test's fixtures.
    await sweepAllStale();

    const neverScored = await seedInvention({ title: "Never scored fixture" });
    const upToDate = await seedInvention({ title: "Up to date fixture" });
    const staleInv = await seedInvention({ title: "Stale fixture" });
    const source = await seedSource();

    // Score both upToDate and staleInv so they each have a latest row.
    const upToDateCompute = await as(app, "test_founder")
      .post(`/api/inventions/${upToDate.id}/commercialization-readiness/compute`);
    expect(upToDateCompute.status).toBe(201);
    const staleCompute = await as(app, "test_founder")
      .post(`/api/inventions/${staleInv.id}/commercialization-readiness/compute`);
    expect(staleCompute.status).toBe(201);
    const staleOriginalComputedAt = staleCompute.body.computedAt;

    // Make staleInv's score stale by linking new evidence after scoring, but
    // leave upToDate and neverScored exactly as they are.
    const [evidence] = await db
      .insert(evidenceItemsTable)
      .values({
        id: newId("evi"),
        inventionId: staleInv.id,
        sourceId: source.id,
        excerpt: "New evidence added after the score was computed.",
        sourceSha256: `sha_${newId("h")}`,
      })
      .returning();

    const bulk = await sweepAllStale();
    // `checkedCount`/`updatedCount` are totals across the whole (paginated)
    // sweep of the shared dev DB (see "Absolute-count test assertions rot
    // in a shared dev DB" memory) — other sessions'/parallel tests'
    // fixtures make an exact equality assertion on the aggregate flake.
    // Assert only what this test's own fixtures guarantee: at least the 2
    // inventions this test itself scored (upToDate + staleInv) were
    // checked somewhere in the sweep, and staleInv is the only one of
    // *this test's* fixtures reported as updated.
    expect(bulk.checkedCount).toBeGreaterThanOrEqual(2);
    const ownUpdates = bulk.results.filter((r) => [upToDate.id, staleInv.id, neverScored.id].includes(r.inventionId));
    expect(ownUpdates).toHaveLength(1);
    expect(ownUpdates[0].inventionId).toBe(staleInv.id);

    // The never-scored invention must not have been touched: still no score.
    const neverScoredRows = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, neverScored.id));
    expect(neverScoredRows).toHaveLength(0);

    // The up-to-date invention must not have been recomputed: still exactly
    // one row, with the same computedAt as when it was first scored.
    const upToDateRows = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, upToDate.id));
    expect(upToDateRows).toHaveLength(1);
    expect(new Date(upToDateRows[0].computedAt).getTime()).toBe(
      new Date(upToDateCompute.body.computedAt).getTime(),
    );

    // The stale invention got a fresh row with a newer computedAt.
    const staleRows = await db
      .select()
      .from(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, staleInv.id));
    expect(staleRows).toHaveLength(2);
    expect(new Date(ownUpdates[0].computedAt).getTime()).toBeGreaterThan(
      new Date(staleOriginalComputedAt).getTime(),
    );

    // Calling it again immediately afterward must be a no-op for this
    // test's own fixtures: nothing of theirs is stale anymore.
    const secondBulk = await sweepAllStale();
    const secondOwnUpdates = secondBulk.results.filter((r) =>
      [upToDate.id, staleInv.id, neverScored.id].includes(r.inventionId),
    );
    expect(secondOwnUpdates).toHaveLength(0);

    await db
      .delete(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, upToDate.id));
    await db
      .delete(commercializationReadinessTable)
      .where(eq(commercializationReadinessTable.inventionId, staleInv.id));
    await db.delete(evidenceItemsTable).where(eq(evidenceItemsTable.id, evidence.id));
    await db.delete(sourcesTable).where(eq(sourcesTable.id, source.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, neverScored.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, upToDate.id));
    await db.delete(inventionsTable).where(eq(inventionsTable.id, staleInv.id));
  });

  it("processes a huge invention list in bounded batches instead of one unbounded sweep", async () => {
    // Simulate a large registry: seed more inventions than a single batch
    // (limit=3 here) can hold, each with a stale score, and confirm the
    // endpoint only ever touches `limit` inventions per call while
    // correctly reporting hasMore/nextOffset so a caller (or the UI) can
    // keep sweeping instead of the request blocking on the whole registry.
    const seeded = [];
    for (let i = 0; i < 7; i += 1) {
      const inv = await seedInvention({ title: `Batch fixture ${i}` });
      const computeRes = await as(app, "test_founder").post(
        `/api/inventions/${inv.id}/commercialization-readiness/compute`,
      );
      expect(computeRes.status).toBe(201);
      // Make every seeded invention's score stale immediately.
      await db
        .update(inventionsTable)
        .set({ inventorshipDisclosure: "Backdated disclosure to force staleness" })
        .where(eq(inventionsTable.id, inv.id));
      seeded.push(inv);
    }

    try {
      const limit = 3;
      let offset = 0;
      let hasMore = true;
      let totalUpdated = 0;
      let batches = 0;
      const seenIds = new Set<string>();

      while (hasMore) {
        const res = await as(app, "test_founder").post(
          `/api/commercialization-readiness/compute-stale?limit=${limit}&offset=${offset}`,
        );
        expect(res.status).toBe(200);
        expect(res.body.limit).toBe(limit);
        expect(res.body.offset).toBe(offset);
        expect(res.body.results.length).toBeLessThanOrEqual(limit);

        for (const r of res.body.results) {
          expect(seenIds.has(r.inventionId)).toBe(false);
          seenIds.add(r.inventionId);
        }

        totalUpdated += res.body.updatedCount;
        hasMore = res.body.hasMore;
        batches += 1;
        if (hasMore) {
          expect(res.body.nextOffset).toBe(offset + limit);
          offset = res.body.nextOffset;
        } else {
          expect(res.body.nextOffset).toBeNull();
        }
      }

      // 7 seeded inventions with limit=3 must take at least 3 batches, and
      // every seeded invention's stale score must have been recomputed
      // exactly once across the whole sweep.
      expect(batches).toBeGreaterThanOrEqual(3);
      for (const inv of seeded) {
        expect(seenIds.has(inv.id)).toBe(true);
      }
      expect(totalUpdated).toBeGreaterThanOrEqual(seeded.length);
    } finally {
      for (const inv of seeded) {
        await db
          .delete(commercializationReadinessTable)
          .where(eq(commercializationReadinessTable.inventionId, inv.id));
        await db.delete(inventionsTable).where(eq(inventionsTable.id, inv.id));
      }
    }
  });
});
