import { Router, type IRouter, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
import {
  db,
  evidenceAssessmentsTable,
  evidenceItemsTable,
  EVIDENCE_DIMENSIONS,
} from "@workspace/db";
import { CreateEvidenceAssessmentBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { groundedJsonCompletion } from "../lib/researchAI";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

router.get(
  "/evidence-assessments",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const { entityType, entityId } = req.query;
    const conditions = [];
    if (typeof entityType === "string")
      conditions.push(eq(evidenceAssessmentsTable.entityType, entityType));
    if (typeof entityId === "string")
      conditions.push(eq(evidenceAssessmentsTable.entityId, entityId));
    const rows = await db
      .select()
      .from(evidenceAssessmentsTable)
      .where(conditions.length ? and(...conditions) : undefined);
    res.json(rows);
  },
);

/**
 * Scores an entity's evidence quality across 9 transparent dimensions.
 * Uses grounded AI when available (reading the entity's evidence
 * excerpts); if the AI is unavailable, falls back to a deterministic
 * heuristic (evidence-count based) and marks confidence "low" — never
 * silently invents a high-confidence score with no basis.
 */
router.post(
  "/evidence-assessments",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = CreateEvidenceAssessmentBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { entityType, entityId } = parsed.data;

    const evidence =
      entityType === "invention"
        ? await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.inventionId, entityId))
        : entityType === "candidate"
          ? await db.select().from(evidenceItemsTable).where(eq(evidenceItemsTable.candidateId, entityId))
          : [];

    let dimensionScores: Record<string, number> = {};
    let overallScore = 0;
    let status = "MISSING";
    let confidence = "low";
    let explanation =
      "No evidence items are linked to this entity, so no quality claim can be made.";

    if (evidence.length > 0) {
      const excerptBlock = evidence
        .map((e, i) => `Evidence ${i + 1} (id=${e.id}): "${e.excerpt}"`)
        .join("\n");

      const ai = await groundedJsonCompletion({
        system:
          "You are a research evidence auditor. Score the evidence quality across " +
          "these 9 dimensions (0-100 each): " +
          EVIDENCE_DIMENSIONS.join(", ") +
          '. Respond with strict JSON: {"dimensionScores":{...9 keys...},' +
          '"overallScore":number,"status":"VERIFIED|STRONG|MODERATE|PARTIAL|WEAK|CONFLICTING|MISSING|UNVERIFIED",' +
          '"confidence":"low|medium|high","explanation":string}. Base every score ' +
          "strictly on the excerpts given — do not assume facts not present in them.",
        user: excerptBlock,
      });

      if (ai && ai.dimensionScores && typeof ai.overallScore === "number") {
        dimensionScores = ai.dimensionScores as Record<string, number>;
        overallScore = ai.overallScore as number;
        status = (ai.status as string) ?? "PARTIAL";
        confidence = (ai.confidence as string) ?? "medium";
        explanation = (ai.explanation as string) ?? "Scored by grounded AI review.";
      } else {
        // Deterministic fallback: more evidence items => higher completeness
        // proxy, but everything else stays conservative and low-confidence.
        for (const dim of EVIDENCE_DIMENSIONS) {
          dimensionScores[dim] = dim === "completeness" ? Math.min(90, evidence.length * 20) : 40;
        }
        overallScore = Math.min(70, 30 + evidence.length * 10);
        status = "PARTIAL";
        confidence = "low";
        explanation = `AI scoring unavailable; heuristic estimate based on ${evidence.length} linked evidence item(s). Founder review recommended.`;
      }
    }

    const [row] = await db
      .insert(evidenceAssessmentsTable)
      .values({
        id: newId("assess"),
        entityType,
        entityId,
        status,
        dimensionScores,
        overallScore,
        confidence,
        supportingEvidenceIds: evidence.map((e) => e.id),
        explanation,
        createdBy: req.userId as string,
      })
      .returning();

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "evidence_assessment.created",
      entityType: "evidence_assessment",
      entityId: row.id,
      metadata: { targetEntityType: entityType, targetEntityId: entityId, overallScore, status },
    });

    res.status(201).json(row);
  },
);

export default router;
