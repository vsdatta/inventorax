import { Router, type IRouter, type Request, type Response } from "express";
import { db, inventionsTable } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

const DECLARED_TARGET = 340; // user's declared body-of-work count

router.get(
  "/reconciliation",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db.select().from(inventionsTable);

    const byStatus: Record<string, number> = {};
    for (const row of rows) {
      byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    }

    const verifiedTotal = byStatus["VERIFIED"] ?? 0;
    const underReviewTotal = byStatus["UNDER_REVIEW"] ?? 0;
    const requiresHumanReviewTotal = byStatus["REQUIRES_HUMAN_REVIEW"] ?? 0;
    const duplicateTotal = byStatus["DUPLICATE_OF_EXISTING"] ?? 0;

    const discrepancies: Array<{
      description: string;
      severity: string;
      relatedInventionId?: string;
    }> = [];

    if (rows.length < DECLARED_TARGET) {
      discrepancies.push({
        description: `${DECLARED_TARGET - rows.length} declared inventions have not yet been registered from any source`,
        severity: "warning",
      });
    }

    for (const row of rows) {
      if (row.status === "REQUIRES_HUMAN_REVIEW") {
        discrepancies.push({
          description: `"${row.title}" requires human review before it can be verified`,
          severity: "critical",
          relatedInventionId: row.id,
        });
      }
    }

    res.json({
      declaredTotal: DECLARED_TARGET,
      verifiedTotal,
      underReviewTotal,
      requiresHumanReviewTotal,
      duplicateTotal,
      discrepancies,
      byStatus,
    });
  },
);

export default router;
