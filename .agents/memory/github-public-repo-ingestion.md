---
name: GitHub repo ingestion is public-only
description: This project has no GitHub connector/token; repo import/preview uses only unauthenticated public endpoints (codeload.github.com zip, public REST API tree listing).
---

Cloud-link ingestion for GitHub repos (`artifacts/api-server/src/lib/github.ts`, `cloudLinks.ts`) works entirely without credentials: metadata/tree via GitHub's public unauthenticated REST API, archive bytes via `codeload.github.com`'s public zip endpoint. Private repos get a clear "not accessible" error rather than a silent failure — there is no path to authenticate as of this writing.

**Why:** No GitHub connector/integration was configured in this project when the feature was built, and adding OAuth/PAT handling was out of scope for the initial cloud-link ingestion task.

**How to apply:** If a future task adds a GitHub connection (OAuth or PAT) for private-repo support, thread it through `fetchGithubRepoMetadata`/`fetchGithubTree`/`downloadGithubRepoZip` as an optional auth header rather than replacing the public-repo path — the unauthenticated path should keep working for public repos even after private-repo support lands.
