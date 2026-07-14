---
name: Grounded AI without embeddings
description: The Replit AI Integrations OpenAI proxy does not expose an embeddings endpoint; semantic search/dedup work must use a different strategy.
---

The OpenAI access provided through Replit's AI Integrations proxy
(`AI_INTEGRATIONS_OPENAI_API_KEY` / `AI_INTEGRATIONS_OPENAI_BASE_URL`) does
not include an embeddings endpoint in this environment.

**Why:** discovered while building candidate-extraction and duplicate-invention
detection for a document/evidence platform — vector similarity search was the
natural first approach but the embeddings call was unavailable through the
proxy.

**How to apply:** when a project needs semantic search, dedup, or "find
similar text" and only has proxy-based OpenAI access, don't reach for
embeddings by default. Alternatives that worked well:
- Grounded chat-completion calls: require the model to return a verbatim
  excerpt (plus a locator like chunk index) alongside any extracted claim,
  and discard ungrounded or failed responses rather than falling back to
  fabricated output.
- Keyword/full-text search or Jaccard-style token-overlap similarity (e.g. on
  titles) for "is this a duplicate of X" checks.
If the project later gets direct (non-proxied) OpenAI/Anthropic API keys,
embeddings may become available — check before assuming this constraint still
holds.
