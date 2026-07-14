---
name: Bounded bulk endpoints
description: Pattern used for turning an unbounded "process every row synchronously" endpoint into a batched, warnable one.
---

When an endpoint loops over an entire table synchronously (e.g. recompute/rescan-all actions), prefer bounded batching over converting to a full background-job system unless one already exists for that domain:

- Add `limit`/`offset` query params (ordered by a stable column like `id`), return `totalCount`/`hasMore`/`nextOffset` in the response.
- Frontend sweeps by looping calls while `hasMore`, aggregating totals for one final toast.
- Add a client-side confirmation dialog when the known item count exceeds a threshold, warning the founder before a slow sweep starts — reuse the existing count already fetched for list views instead of adding a new count endpoint.

**Why:** matches how `POST /commercialization-readiness/compute-stale` was fixed — avoids inventing a background-job table when the read-heavy per-row work (several DB round trips each) is the actual bottleneck, and batching + a warning dialog is enough to keep single requests bounded.

**How to apply:** any other "operate on every X" endpoint (e.g. the `/commercialization-readiness` GET summary, which has the same N+1 shape) should follow the same pattern rather than introducing a new async job queue.
