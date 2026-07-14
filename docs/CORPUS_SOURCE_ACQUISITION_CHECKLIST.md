# Corpus Source Acquisition Checklist

For the 346+ corpus reconciliation to populate real, item-level records (not fabricated ones), each named portfolio needs its own canonical source material. This checklist was cross-checked against the Google Drive connection currently granted to the app (`drive.file` scope — only files explicitly shared with the app are visible) and the app's own `sources` table.

**Already available — can be processed today:**

| Portfolio | What's already shared/imported | What it enables now | What's still missing for full reconciliation |
|---|---|---|---|
| **Orgenyx** | `Orgenyx Replit.zip` — shared via Drive, already imported as a source (synced 2026-07-14) | Can run today's project-audit pipeline on it to extract code intelligence, mechanisms, and invention candidates as *audit-derived* evidence | The declared canonical registry (INV-001 through INV-063) as a structured list — a canonical registry file, CSV/spreadsheet export, or Markdown registry mapping each of the 63 IDs to a title/mechanism/status. Without that, audit-derived candidates can't be matched back to the declared INV-### identities. |
| **Dyntris** | `Dyntris Replit.zip` — shared via Drive, already imported as a source | Same as above — audit pipeline can run now | No declared item-level registry has been described for Dyntris in the continuation prompt at all; needs a canonical registry file or confirmation that Dyntris has no separate numbered registry (i.e. its corpus is code-only). |

**Nothing shared yet — needs upload:**

| Portfolio | Declared scope (per prompt) | Needed to populate item-level records |
|---|---|---|
| **AegisLayer** | 116 canonical records | Canonical registry file (CSV/spreadsheet/Markdown) listing all 116 records with ID, title, mechanism; source-code archive if available; any prior forensic audit or implementation report; patent/provisional linkage if any |
| **LIFYNX** | Stated 123-record corpus (do not fabricate missing item-level records) | Canonical registry or spreadsheet — if only a count exists and no item-level document, reconciliation will record LIFYNX as a source-level baseline (123 declared, 0 imported) and flag an extraction task, per instruction, rather than inventing 123 titles |
| **AAIU** | Stated 21-record corpus; capabilities must be kept separate from inventions | Registry/spreadsheet distinguishing "capability" rows from "invention" rows explicitly — this distinction can't be inferred without the source document |
| **Praesora** | INV-001 through INV-012 | Canonical registry file or spreadsheet mapping the 12 IDs; source code / implementation evidence if available |
| **RESE** | Separate 12-invention family — must not be auto-merged with Praesora even though both are numbered similarly | Canonical registry file; explicit confirmation of any relationship to Praesora if one exists, so it can be modeled as a documented relationship rather than an assumed merge |
| **RYVYNX** | Preserve separate identity from RYVYNX-SC | Canonical registry file/spreadsheet |
| **RYVYNX-SC** | Preserve separate identity from RYVYNX | Canonical registry file/spreadsheet; any documentation of its relationship to RYVYNX (subcomponent? variation? fully distinct?) |
| **OrivanX** | Not yet quantified in prior docs | Canonical registry file or spreadsheet; declared count if no full registry exists yet |
| **Astovix** | Not yet quantified in prior docs | Canonical registry file or spreadsheet; declared count |
| **Runex** | Not yet quantified in prior docs | Canonical registry file or spreadsheet; declared count |
| **VND TECH platform inventions** | Umbrella/parent-company inventions not otherwise assigned to a named portfolio | A registry or list of what falls under this bucket vs. the named portfolios above, to avoid double-counting |

## Per-portfolio document types that are useful wherever available (not all required)

- Canonical registry file (authoritative source of truth for that portfolio's numbering)
- CSV or spreadsheet export of the same
- Markdown registry (if that's the native format used for a portfolio)
- Source-code archive (enables audit-pipeline extraction, as already done for Orgenyx/Dyntris)
- Prior forensic audit or implementation report (evidence for implementation-maturity fields)
- Patent/provisional filing linkage (for patent-support labeling — informational only, never used to claim patentability)
- Runtime evidence (test results, deployment records, production usage) if it exists
- Aliases / renamed-invention map (for portfolios that have gone through naming changes, so old names can be preserved as historical references rather than lost)
- Historical version records (prior registry versions, so churn is visible instead of silently overwritten)

## How to provide these

Upload files directly into the app's Source Vault (any of txt/md/json/yaml/csv/pdf/docx/zip are already supported by the existing ingestion pipeline), or share them with the app's connected Google Drive account so they appear in the Drive import panel. Either path lands them as a `sources` row with full provenance, ready for the Milestone F2 bulk-import framework once it's built.

## What happens without these documents

Per the no-fabrication rule, the corpus reconciliation framework (Milestone F) will still be built and will track each portfolio's *declared* count as a baseline — it just won't have item-level rows to reconcile against until the above documents arrive. This is deliberate: a portfolio showing "123 declared / 0 imported / awaiting source" is honest; inventing 123 titles to make the count "look reconciled" would not be.
