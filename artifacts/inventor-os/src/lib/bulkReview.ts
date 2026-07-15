// Shared bulk-action loop for the Founder Review Command Center. This is a
// plain, framework-free helper so it can be unit tested without a DOM, and
// so every call site (currently: bulk candidate approve/reject) drives the
// *same* single-item mutation function per item rather than inventing a
// second, parallel mutation path. Per the standing architectural rule, the
// only thing that may create/mutate an invention row is the existing
// founder-gated single-candidate review endpoint — this helper only loops
// calls to whatever single-item action function it's given.

export type BulkReviewItemResult =
  | { id: string; status: "success" }
  | { id: string; status: "error"; error: string };

/**
 * Runs `action(id)` once per id, never aborting the batch on an individual
 * failure. Every id gets exactly one call and exactly one result — a
 * partial failure is reported for that item alone, never silently dropped
 * and never treated as blocking the rest of the batch.
 */
export async function runBulkReview(
  ids: string[],
  action: (id: string) => Promise<unknown>,
): Promise<BulkReviewItemResult[]> {
  const settled = await Promise.allSettled(ids.map((id) => action(id)));
  return settled.map((result, i) => {
    const id = ids[i]!;
    if (result.status === "fulfilled") {
      return { id, status: "success" };
    }
    const reason = result.reason;
    const error =
      reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "Unknown error";
    return { id, status: "error", error };
  });
}

export function summarizeBulkReview(results: BulkReviewItemResult[]): {
  succeeded: number;
  failed: number;
  failedIds: string[];
} {
  const failed = results.filter((r) => r.status === "error");
  return {
    succeeded: results.length - failed.length,
    failed: failed.length,
    failedIds: failed.map((r) => r.id),
  };
}
