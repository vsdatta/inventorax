import { describe, expect, it, vi } from "vitest";
import { runBulkReview, summarizeBulkReview } from "./bulkReview";

// Bulk approve/reject in the Founder Review Command Center must loop the
// existing single-candidate review-mutation endpoint once per selected
// candidate, and report each item's outcome individually rather than
// aborting the batch or silently reporting "all succeeded" when one item
// fails.

describe("runBulkReview", () => {
  it("calls the action exactly once per id and reports N successes for N candidates", async () => {
    const action = vi.fn(async (_id: string) => ({ ok: true }));
    const ids = ["cand_1", "cand_2", "cand_3"];

    const results = await runBulkReview(ids, action);

    expect(action).toHaveBeenCalledTimes(3);
    expect(action).toHaveBeenNthCalledWith(1, "cand_1");
    expect(action).toHaveBeenNthCalledWith(2, "cand_2");
    expect(action).toHaveBeenNthCalledWith(3, "cand_3");
    expect(results).toEqual([
      { id: "cand_1", status: "success" },
      { id: "cand_2", status: "success" },
      { id: "cand_3", status: "success" },
    ]);
  });

  it("reports a simulated partial failure per-item without failing the whole batch", async () => {
    const ids = ["cand_1", "cand_2", "cand_3"];
    const action = vi.fn(async (id: string) => {
      if (id === "cand_2") {
        throw new Error("Candidate not found");
      }
      return { ok: true };
    });

    const results = await runBulkReview(ids, action);

    expect(action).toHaveBeenCalledTimes(3);
    expect(results).toEqual([
      { id: "cand_1", status: "success" },
      { id: "cand_2", status: "error", error: "Candidate not found" },
      { id: "cand_3", status: "success" },
    ]);

    const summary = summarizeBulkReview(results);
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.failedIds).toEqual(["cand_2"]);
  });

  it("never silently reports a failed batch as fully successful", async () => {
    const ids = ["cand_1", "cand_2"];
    const action = vi.fn(async () => {
      throw new Error("already resolved by another reviewer");
    });

    const results = await runBulkReview(ids, action);
    const summary = summarizeBulkReview(results);

    expect(summary.succeeded).toBe(0);
    expect(summary.failed).toBe(2);
    expect(results.every((r) => r.status === "error")).toBe(true);
  });
});
