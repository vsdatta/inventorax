import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, inventionComparisonsTable, inventionsTable, evidenceItemsTable } from "@workspace/db";
import { CompareInventionsBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";
import { groundedJsonCompletion } from "../lib/researchAI";

const router: IRouter = Router();

router.get(
  "/invention-comparisons",
  requireAuth,
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db.select().from(inventionComparisonsTable);
    res.json(rows);
  },
);

/**
 * Compares two inventions on mechanism/architecture/workflow/technical
 * effect (not just title text) and classifies the relationship. Grounded in
 * the inventions' own descriptions + evidence excerpts; if the AI is
 * unavailable the comparison is recorded as INSUFFICIENT_EVIDENCE rather
 * than guessing.
 */
router.post(
  "/invention-comparisons/compare",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CompareInventionsBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { inventionAId, inventionBId } = parsed.data;
    const [a] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, inventionAId));
    const [b] = await db.select().from(inventionsTable).where(eq(inventionsTable.id, inventionBId));
    if (!a || !b) {
      res.status(404).json({ error: "One or both inventions not found" });
      return;
    }
    const evidenceA = await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.inventionId, a.id));
    const evidenceB = await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.inventionId, b.id));

    const ai = await groundedJsonCompletion({
      system:
        "You compare two candidate inventions on mechanism, architecture, data " +
        "flow, control logic, and technical effect — not just title wording. " +
        'Classify the relationship as one of: EXACT_DUPLICATE, NEAR_DUPLICATE, ' +
        "VARIATION, IMPROVEMENT, SUBCOMPONENT, PARENT_CHILD, DISTINCT, " +
        'INSUFFICIENT_EVIDENCE. Respond with strict JSON: {"classification":string,' +
        '"similarities":string[],"differences":string[],"confidence":"low|medium|high",' +
        '"recommendedAction":string}.',
      user:
        `Invention A: "${a.title}"\n${a.description}\nEvidence: ${evidenceA.map((e) => e.excerpt).join(" | ")}\n\n` +
        `Invention B: "${b.title}"\n${b.description}\nEvidence: ${evidenceB.map((e) => e.excerpt).join(" | ")}`,
    });

    const result = ai ?? {
      classification: "INSUFFICIENT_EVIDENCE",
      similarities: [],
      differences: [],
      confidence: "low",
      recommendedAction:
        "AI comparison unavailable; a founder should manually compare mechanism and architecture.",
    };

    const [row] = await db
      .insert(inventionComparisonsTable)
      .values({
        id: newId("cmp"),
        inventionAId,
        inventionBId,
        classification: result.classification as string,
        similarities: result.similarities ?? [],
        differences: result.differences ?? [],
        evidenceIds: [...evidenceA.map((e) => e.id), ...evidenceB.map((e) => e.id)],
        confidence: (result.confidence as string) ?? "low",
        recommendedAction: result.recommendedAction as string,
        createdBy: req.userId as string,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "invention_comparison.created",
      entityType: "invention_comparison",
      entityId: row.id,
      metadata: { classification: row.classification },
    });

    res.status(201).json(row);
  },
);

export default router;
