---
name: Google Drive connector scope limitation
description: The Replit Google Drive connection/connector grants drive.file (not drive.readonly/drive) — affects any feature claiming to sync "all of Drive".
---

The Google Drive integration's OAuth grant (as surfaced via
`addIntegration`/`viewIntegration` renderedContent) only includes
`drive.file` (plus drive.appdata, drive.photos.readonly, docs, sheets,
activity) — it does **not** include `drive.readonly` or `drive`.

**Why this matters:** `drive.file` only exposes files the user has
explicitly opened or shared with the app (via Drive's picker/share UI), never
an arbitrary recursive scan of the user's whole Drive tree. A feature that
promises "connect your Drive folder and everything in it syncs automatically"
cannot be honestly built on this scope — building it anyway (e.g. calling
`files.list` with no `q` filter and assuming it returns the whole Drive) will
appear to work in testing (agent's own test files) but return an
almost-empty list for a real user who hasn't opened files with the app.

**How to apply:** When a spec/constitution calls for "recursive
synchronization" or "canonical corpus" from Google Drive, implement what the
`drive.file` scope actually supports (list/import files already granted to
the app) and disclose the limitation in the UI/docs rather than silently
under-delivering or overclaiming. If true recursive full-Drive sync is
required, that needs a broader-scope connector/consent flow — flag it as a
scope change requiring explicit user OAuth re-consent, not a routine build
step.
