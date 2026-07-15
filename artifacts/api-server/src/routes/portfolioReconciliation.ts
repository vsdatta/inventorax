import { Router, type IRouter, type Request, type Response } from "express";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import {
  db,
  portfoliosTable,
  inventionCandidatesTable,
  inventionsTable,
  entityLinksTable,
} from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

// Candidate review outcomes that mean "this row turned out to already exist
// elsewhere" rather than becoming a new invention — counted as `duplicate`,
// never as `unique`.
const DUPLICATE_CANDIDATE_STATUSES = ["duplicate", "merged", "variation"];

const IMPLEMENTS_RELATIONS = ["IMPLEMENTS", "IMPLEMENTED_IN", "implements"];

/**
 * Per-portfolio reconciliation breakdown (Milestone F3). Every number here
 * is a live count from portfolios/invention_candidates/inventions/
 * entity_links — nothing is estimated or backfilled. A portfolio with zero
 * imports still appears, honestly reporting 0s and an "awaiting source"
 * next action, per the no-fabrication rule established across this project.
 */
router.get(
  "/portfolios/reconciliation",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const portfolios = await db
      .select()
      .from(portfoliosTable)
      .orderBy(asc(portfoliosTable.name));

    const candidates = await db
      .select()
      .from(inventionCandidatesTable)
      .where(eq(inventionCandidatesTable.origin, "registry_import"));

    const candidateIds = candidates.map((c) => c.id);
    const promotedInventions = candidateIds.length
      ? await db
          .select()
          .from(inventionsTable)
          .where(inArray(inventionsTable.createdFromCandidateId, candidateIds))
      : [];

    const inventionIds = promotedInventions.map((inv) => inv.id);
    const implementsLinks = inventionIds.length
      ? await db
          .select()
          .from(entityLinksTable)
          .where(
            and(
              eq(entityLinksTable.active, true),
              inArray(entityLinksTable.relation, IMPLEMENTS_RELATIONS),
              or(
                inArray(entityLinksTable.sourceId, inventionIds),
                inArray(entityLinksTable.targetId, inventionIds),
              ),
            ),
          )
      : [];
    const implementedInventionIds = new Set<string>();
    for (const link of implementsLinks) {
      if (inventionIds.includes(link.sourceId)) implementedInventionIds.add(link.sourceId);
      if (inventionIds.includes(link.targetId)) implementedInventionIds.add(link.targetId);
    }

    const candidatesByPortfolio = new Map<string, typeof candidates>();
    for (const c of candidates) {
      if (!c.portfolioId) continue;
      const list = candidatesByPortfolio.get(c.portfolioId) ?? [];
      list.push(c);
      candidatesByPortfolio.set(c.portfolioId, list);
    }

    const inventionsByCandidateId = new Map(
      promotedInventions.map((inv) => [inv.createdFromCandidateId as string, inv]),
    );

    const report = portfolios.map((portfolio) => {
      const portfolioCandidates = candidatesByPortfolio.get(portfolio.id) ?? [];
      const importedCount = portfolioCandidates.length;
      const pendingCount = portfolioCandidates.filter((c) => c.status === "pending").length;
      const duplicateCount = portfolioCandidates.filter((c) =>
        DUPLICATE_CANDIDATE_STATUSES.includes(c.status),
      ).length;

      const portfolioInventions = portfolioCandidates
        .map((c) => inventionsByCandidateId.get(c.id))
        .filter((inv): inv is (typeof promotedInventions)[number] => Boolean(inv));
      const uniqueCount = portfolioInventions.length;
      const verifiedCount = portfolioInventions.filter((inv) => inv.status === "VERIFIED").length;
      const implementedCount = portfolioInventions.filter((inv) =>
        implementedInventionIds.has(inv.id),
      ).length;

      let nextAction: string;
      if (importedCount === 0) {
        nextAction = "awaiting source";
      } else if (pendingCount > 0) {
        nextAction = `${pendingCount} candidate${pendingCount === 1 ? "" : "s"} pending review`;
      } else if (uniqueCount === 0) {
        nextAction = "all imported rows resolved as duplicates/variations — no new inventions registered";
      } else if (verifiedCount < uniqueCount) {
        nextAction = `${uniqueCount - verifiedCount} invention${uniqueCount - verifiedCount === 1 ? "" : "s"} awaiting verification`;
      } else {
        nextAction = "reconciled";
      }

      let confidence: "low" | "medium" | "high";
      if (importedCount === 0 || portfolio.declaredCount === null || !portfolio.declaredCountConfirmed) {
        confidence = "low";
      } else if (importedCount < portfolio.declaredCount) {
        confidence = "medium";
      } else {
        confidence = "high";
      }

      return {
        id: portfolio.id,
        name: portfolio.name,
        declaredCount: portfolio.declaredCount,
        declaredCountConfirmed: portfolio.declaredCountConfirmed,
        importedCount,
        pendingCount,
        uniqueCount,
        verifiedCount,
        implementedCount,
        duplicateCount,
        nextAction,
        confidence,
        relationshipNotes: portfolio.relationshipNotes,
      };
    });

    res.json({ portfolios: report });
  },
);

export default router;
