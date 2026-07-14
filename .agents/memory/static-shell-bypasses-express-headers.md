---
name: Static shell bypasses Express security headers
description: Why security headers set in app.ts don't show up on the deployed HTML shell, and why "it's in the code" isn't the same as "it's verified in production".
---

For an artifact whose production `serve` mode is `static` (publicDir), the HTML
shell (`GET /`) is served directly by the platform's static-file infrastructure,
not by the Express app. Any header set in `app.ts` middleware (Helmet, the
custom `Cache-Control`/`X-Robots-Tag` middleware, etc.) only applies to routes
the Express app actually handles — for this project, that's `/api/*`. The root
page will show generic platform headers (e.g. `cache-control: private` from
the Google Frontend proxy) with none of the app's intended security headers.

**Why:** discovered while externally curling the deployed production URL for
InventoraX OS — `GET /` had no CSP/no-store/noindex headers even though
`app.ts` sets all three, because those only fire on `/api/*` requests that
actually reach Express.

**How to apply:** when verifying security headers "in production," check both
the API routes (via Express) and the root/static HTML response separately —
passing on one says nothing about the other. If the static shell itself needs
security headers, they must be configured at the static-hosting/proxy layer
(deployment config), not by adding more Express middleware.

Separately: production can be running an older successful build than the
current source tree. Confirmed by curling `https://inventorax.com` — CORS
reflected an arbitrary `Origin` with credentials (an old, unrestricted CORS
behavior) and `robots.txt` said `Allow: /`, even though the current source has
a strict origin allowlist and a `Disallow: /` robots.txt. "The code has the
fix" is not evidence the fix is live — only a fresh publish + a fresh external
curl against the live URL is. The agent cannot trigger a publish itself; only
the user can click Publish.
