import { Router, type IRouter, type Request, type Response } from "express";
import { db, portfoliosTable, inventionCandidatesTable } from "@workspace/db";
import { asc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

// Declared baselines documented in docs/CORPUS_SOURCE_ACQUISITION_CHECKLIST.md.
// declaredCount is null and declaredCountConfirmed is false wherever the
// checklist has no documented figure yet ("not yet quantified") — per the
// no-fabrication rule, we never guess a count to fill the gap.
const DECLARED_PORTFOLIO_SEED: Array<{
  id: string;
  name: string;
  declaredCount: number | null;
  declaredCountConfirmed: boolean;
  relationshipNotes: string | null;
}> = [
  {
    id: "orgenyx",
    name: "Orgenyx",
    declaredCount: 63,
    declaredCountConfirmed: true,
    relationshipNotes:
      "Declared registry INV-001 through INV-063. Source archive already imported; canonical registry file still needed to match audit-derived candidates back to INV-### identities.",
  },
  {
    id: "dyntris",
    name: "Dyntris",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes:
      "No declared item-level registry described yet. Source archive already imported; may be code-only with no separate numbered registry, pending confirmation.",
  },
  {
    id: "aegislayer",
    name: "AegisLayer",
    declaredCount: 116,
    declaredCountConfirmed: true,
    relationshipNotes: null,
  },
  {
    id: "lifynx",
    name: "LIFYNX",
    declaredCount: 123,
    declaredCountConfirmed: true,
    relationshipNotes:
      "Stated 123-record corpus. No item-level registry document yet — track as declared baseline only, do not fabricate item-level rows.",
  },
  {
    id: "aaiu",
    name: "AAIU",
    declaredCount: 21,
    declaredCountConfirmed: true,
    relationshipNotes:
      "Capability rows must be kept distinct from invention rows; distinction requires the source registry document.",
  },
  {
    id: "praesora",
    name: "Praesora",
    declaredCount: 12,
    declaredCountConfirmed: true,
    relationshipNotes: "Declared registry INV-001 through INV-012.",
  },
  {
    id: "rese",
    name: "RESE",
    declaredCount: 12,
    declaredCountConfirmed: true,
    relationshipNotes:
      "Separate 12-invention family. Must NOT be auto-merged with Praesora despite similar numbering, unless an explicit relationship is documented.",
  },
  {
    id: "ryvynx",
    name: "RYVYNX",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes: "Preserve separate identity from RYVYNX-SC.",
  },
  {
    id: "ryvynx-sc",
    name: "RYVYNX-SC",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes:
      "Preserve separate identity from RYVYNX. Relationship (subcomponent/variation/fully distinct) not yet documented.",
  },
  {
    id: "orivanx",
    name: "OrivanX",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes: "Not yet quantified in prior docs.",
  },
  {
    id: "astovix",
    name: "Astovix",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes: "Not yet quantified in prior docs.",
  },
  {
    id: "runex",
    name: "Runex",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes: "Not yet quantified in prior docs.",
  },
  {
    id: "vnd-tech-platform",
    name: "VND TECH platform inventions",
    declaredCount: null,
    declaredCountConfirmed: false,
    relationshipNotes:
      "Umbrella/parent-company bucket for inventions not otherwise assigned to a named portfolio above. Needs a registry to avoid double-counting against the named portfolios.",
  },
];

// Idempotent — safe to call on every request. Only inserts rows that don't
// already exist by name; never overwrites a row a founder may have since
// edited (e.g. after uploading a canonical registry and confirming a count).
async function ensurePortfoliosSeeded(): Promise<void> {
  await db
    .insert(portfoliosTable)
    .values(DECLARED_PORTFOLIO_SEED)
    .onConflictDoNothing({ target: portfoliosTable.name });
}

router.get(
  "/portfolios",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    await ensurePortfoliosSeeded();

    const [portfolios, importedCounts] = await Promise.all([
      db.select().from(portfoliosTable).orderBy(asc(portfoliosTable.name)),
      db
        .select({
          portfolioId: inventionCandidatesTable.portfolioId,
          count: sql<number>`count(*)`,
        })
        .from(inventionCandidatesTable)
        .where(eq(inventionCandidatesTable.origin, "registry_import"))
        .groupBy(inventionCandidatesTable.portfolioId),
    ]);
    const importedCountByPortfolio = new Map(
      importedCounts.map((r) => [r.portfolioId, Number(r.count)]),
    );

    // importedCount reflects real registry-import rows landed as candidates
    // (Milestone F2). matchedCount — reconciling those against audit-derived
    // candidates — is a later refinement (out of scope here), so it's
    // reported honestly as 0 rather than guessed.
    res.json({
      portfolios: portfolios.map((p) => ({
        id: p.id,
        name: p.name,
        declaredCount: p.declaredCount,
        declaredCountConfirmed: p.declaredCountConfirmed,
        importedCount: importedCountByPortfolio.get(p.id) ?? 0,
        matchedCount: 0,
        relationshipNotes: p.relationshipNotes,
      })),
    });
  },
);

export default router;
