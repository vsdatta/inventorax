---
name: Drive folder listing error handling parity
description: When a preview path and an execute path both call the same fallible external listing, both must catch failures the same way — mismatched try/catch coverage causes a generic 500/404 where the user should instead see the domain-specific (e.g. scope-escalation) outcome.
---

`previewCloudLink` wrapped `listDriveFolderChildren` in try/catch (treating a failed listing the same as an empty one, which triggers the scope-escalation disclosure). `importCloudLink`'s parallel branch initially called the same function unguarded — a real Drive API failure (e.g. invalid/inaccessible folder id) threw past the route handler and surfaced as an opaque generic-error status instead of the same scope-escalation path the preview already promised the user.

**Why:** Caught by an integration test hitting the real Google Drive API with a syntactically valid but inaccessible folder id — the preview endpoint handled it gracefully, the import endpoint did not, even though they're supposed to agree on the outcome for the same input.

**How to apply:** Whenever a dry-run/preview function and its corresponding execute/import function both call the same fallible external lookup, write (or grep for) the failure-handling in both and diff them. If one wraps the call in try/catch to normalize a specific failure mode, the other must too, or add an integration test that exercises the real failure path (not just a mocked happy path) for both.
