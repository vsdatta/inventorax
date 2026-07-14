---
name: Prefer deterministic scoring over AI-generated scores for gating decisions
description: When a score gates a workflow decision (e.g. readiness, risk), compute it with explainable rules, not an AI call.
---

For scores that gate a workflow decision (e.g. "is this invention
commercialization-ready?"), compute them with a deterministic, rule-based
weighted formula over concrete evidence (presence of linked evidence,
disclosures, validation records, absence of unresolved duplicate signals,
etc.) rather than an AI-generated score.

**Why:** a deterministic score is explainable (each factor can be shown to the
user with why it is/isn't met), reproducible in tests without mocking an LLM,
and still available when no AI key is configured — consistent with the
project's honest-degradation contract (never fabricate, degrade gracefully).

**How to apply:** reserve AI calls for open-ended extraction/summarization
(e.g. pulling code symbols or architecture components from source text) where
there's no fixed rule to apply; use plain weighted-factor functions for
anything that gates founder-facing decisions or review queues. Also note: a
factor like "no unresolved duplicate signal" will read as trivially "met" for
a brand-new record with zero related rows yet — write test expectations
against the real weighted total, not an assumed floor of 0.
