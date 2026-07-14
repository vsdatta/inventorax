---
name: Founder-gated invention promotion
description: Architectural rule for the VND Inventor Intelligence OS — only one endpoint may create or mutate registered inventions.
---

In the VND Inventor Intelligence OS, AI-proposed invention candidates
(`inventionCandidates` table) are never automatically promoted to registered
inventions (`inventions` table). Only a single review-decision endpoint
(`POST /candidates/:id/review`, actions: approve/reject/duplicate/variation/
improvement/merge/request_evidence/rename/assign_family/lock) is allowed to
create or mutate invention rows.

**Why:** the user's non-negotiable Phase 1 requirement was "mandatory founder
review" — no candidate becomes part of the permanent record without an
explicit human decision, and every promotion must be traceable to a specific
reviewer action recorded in the append-only audit log.

**How to apply:** any future feature that touches inventions (bulk import,
migration tooling, admin scripts, new UI flows) must route through this same
review-decision path, or explicitly get new founder sign-off to add a second
path — never write directly to the inventions table from elsewhere.
