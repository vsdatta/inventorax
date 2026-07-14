---
name: pdf-parse v2 class API
description: pdf-parse v2 changed its public API from a default function to a class — old snippets/training data are wrong.
---

`pdf-parse` v2 does not export a default function you call as
`pdfParse(buffer)`. It exports a `PDFParse` class; you instantiate it and call
an instance method to extract text.

**Why:** this is a breaking change from the widely-known v1 API that most
training data and examples still assume; using the old pattern fails silently
or throws at runtime, not at typecheck (depending on typing setup).

**How to apply:** before wiring up PDF text extraction with this package,
check the installed version's actual exported shape (`grep`/read its `.d.ts`
or README) rather than assuming the classic default-function call signature.
