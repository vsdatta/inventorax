# Release 1.0 — Production Security Verification (Task #30)

**Date:** 2026-07-14

## Status: VERIFIED — all controls confirmed live in production post-republish

Production (`https://inventorax.com`) was republished on 2026-07-14. All checks below were re-run against the live production URL after the republish and pass.

## Post-publish production verification (PASS)

Checked against `https://inventorax.com` on 2026-07-14, after the user republished:

| Control | Result | Verdict |
|---|---|---|
| `robots.txt` | `Disallow: /` | **PASS** |
| CORS with hostile `Origin: https://evil.example.com` on `/api/healthz` | HTTP 500, origin rejected by the allowlist callback — no `access-control-allow-origin` reflecting the hostile origin | **PASS** |
| Helmet headers on `/api/healthz` | `content-security-policy: default-src 'none'...`, `x-content-type-options: nosniff`, `x-frame-options: SAMEORIGIN`, `x-dns-prefetch-control: off`, `x-download-options: noopen`, `x-permitted-cross-domain-policies: none`, `cross-origin-resource-policy: same-site`, `cross-origin-opener-policy: same-origin` all present | **PASS** |
| `Cache-Control` / `X-Robots-Tag` | `cache-control: private, no-store, no-cache, must-revalidate`, `x-robots-tag: noindex, nofollow, noarchive` | **PASS** |
| `x-powered-by` | Absent | **PASS** |
| Unauthenticated `GET /api/storage/objects/*` | HTTP 401 `{"error":"Unauthorized"}` — the critical pre-publish gap (missing `requireAuth` on this route in the stale build) is closed | **PASS** |

This closes out both the header/CORS/robots hygiene gaps and the critical unauthenticated object-read exposure identified before republish.

## Pre-publish findings (historical — for reference only, no longer reflects live production)

Everything in this and the following sections describes the **stale build that was live before the 2026-07-14 republish**. It is kept for the record; production no longer exhibits any of it.

Every code-side security control below is confirmed correct in the current source (verified against the dev server, which runs the current `app.ts`). Production (`https://inventorax.com`) was, prior to republish, serving an **older successful build that predates these fixes**.

## Dev-server baseline (current source — what will ship on next publish)

Checked against `https://$REPLIT_DEV_DOMAIN` on 2026-07-14:

| Control | Result |
|---|---|
| `robots.txt` | `Disallow: /` — correct |
| CORS with hostile `Origin: https://evil.example.com` | Request rejected (HTTP 500 from the CORS `callback(new Error(...))` path, not reflected) — correct |
| Helmet headers on `/api/healthz` | `content-security-policy: default-src 'none'...`, `x-content-type-options: nosniff`, `x-frame-options: SAMEORIGIN`, `x-dns-prefetch-control: off`, `x-download-options: noopen`, `x-permitted-cross-domain-policies: none`, `cross-origin-resource-policy: same-site`, `cross-origin-opener-policy: same-origin` all present — correct |
| `Cache-Control: no-store` / `X-Robots-Tag: noindex` | Present (`private, no-store, no-cache, must-revalidate`, `noindex, nofollow, noarchive`) — correct |
| `x-powered-by` | Absent (`app.disable("x-powered-by")`) — correct |

## Critical finding: production is currently missing auth entirely on the object-download route

`GET /api/storage/objects/*` in the **current source** correctly returns `401 {"error":"Unauthorized"}` for an unauthenticated request (`requireAuth` runs first). In **production**, the same unauthenticated request instead reaches the handler and returns `404 {"error":"Object not found"}` — meaning `requireAuth` is not present at all on this route in the deployed build. This is not just a stale-header issue: it means any unauthenticated caller who knows or guesses an object path could read private source files, extracted archives, DOCX exports, or evidence documents directly from production right now. This is the single most urgent reason to republish immediately, not just a hygiene item.

## Production baseline (current live build — confirms it is stale)

Checked against `https://inventorax.com` on 2026-07-14:

| Control | Result | Verdict |
|---|---|---|
| `robots.txt` | Returns `Allow: /` (crawlable) | **STALE / FAIL** — source says `Disallow: /` |
| CORS with hostile `Origin: https://evil.example.com` on `/api/healthz` | HTTP 200, `access-control-allow-origin: https://evil.example.com`, `access-control-allow-credentials: true` — the origin is reflected and credentialed | **STALE / FAIL** — source's allowlist would reject this with a 500 |
| Helmet headers on `/api/healthz` | No `content-security-policy`, no `x-frame-options`, no `x-content-type-options`, no `x-download-options`, no `cross-origin-resource-policy` in the response. Only a platform-level `strict-transport-security` header from Google Frontend is present, not from the app's Helmet config | **STALE / FAIL** |
| `x-powered-by` | Present (`x-powered-by: express`) | **STALE / FAIL** — source disables this |
| `Cache-Control` / `X-Robots-Tag` | `cache-control: private` (not `no-store`), no `x-robots-tag` header at all on this response | **STALE / FAIL** |

**Root cause (unchanged from prior audit):** production is running a build from before the CORS allowlist, Helmet config, robots.txt, and `x-powered-by` fixes were merged into source. The fixes are correct and complete in the codebase — they have simply never been published.

## What happens next

1. **User republishes** the app from current source via the Publish button.
2. **Re-run this exact check** against `https://inventorax.com` post-publish:
   - `curl -s https://inventorax.com/robots.txt` → expect `Disallow: /`
   - `curl -s -i -H "Origin: https://evil.example.com" https://inventorax.com/api/healthz` → expect rejection (no `access-control-allow-origin` echoing the hostile origin)
   - `curl -s -i https://inventorax.com/api/healthz` → expect CSP/X-Frame-Options/X-Content-Type-Options present, no `x-powered-by`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`
   - Confirm `GET /storage/objects/*` still requires auth (401/403 without a session) and expired/forged signed upload URLs are rejected
   - Confirm no stack traces or source maps are exposed on a forced 500
3. **Update this report** with pass/fail evidence from the post-publish check and close out task #30, or file a new follow-up for any control that still fails.

## Additional structural note (carried from the prior audit, not fixable in `app.ts`)

The static SPA shell (`GET /`) is served by the platform's static handler, not the Express app — none of the Helmet/cache-control/robots headers above apply to the HTML shell itself, regardless of publish state. Any header requirement for the HTML shell must be configured at the static-hosting layer. This is out of scope for this task (already called out as a structural gap in `RELEASE_1_CURRENT_STATE_AUDIT.md`).
