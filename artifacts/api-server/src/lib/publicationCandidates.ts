import { eq } from "drizzle-orm";
import {
  db,
  publicationCandidatesTable,
  contributionInventionLinksTable,
  type ResearchContribution,
} from "@workspace/db";
import { newId } from "./ids";
import { recordAuditEvent } from "./audit";
import { groundedJsonCompletion } from "./researchAI";

const DEFAULT_PUBLICATION_TYPE = "technical_report" as const;

/**
 * Generates a grounded publication candidate from an approved (canonical)
 * research contribution. Requires canonical status — publishing from an
 * unreviewed contribution would smuggle an unvetted claim into a citable
 * document. Shared between the manual `/publication-candidates` endpoint
 * and the automatic cascade that fires the moment a founder approves a
 * contribution, so both produce the exact same draft shape.
 *
 * Idempotent: if a candidate already exists for this contribution, it is
 * returned unchanged instead of generating a duplicate — this matters for
 * the cascade, which can be invoked more than once for the same
 * contribution (e.g. an edit after approval) without spamming the review
 * queue with near-identical drafts.
 */
export async function generatePublicationCandidateForContribution(
  contribution: ResearchContribution,
  opts: {
    createdBy?: string;
    workingTitle?: string;
    publicationType?: (typeof publicationCandidatesTable.$inferInsert)["publicationType"];
    trigger: "manual" | "auto_on_approval";
  },
): Promise<{ candidate: typeof publicationCandidatesTable.$inferSelect; created: boolean }> {
  const [existing] = await db
    .select()
    .from(publicationCandidatesTable)
    .where(eq(publicationCandidatesTable.contributionId, contribution.id))
    .limit(1);
  if (existing) {
    return { candidate: existing, created: false };
  }

  const links = await db
    .select()
    .from(contributionInventionLinksTable)
    .where(eq(contributionInventionLinksTable.contributionId, contribution.id));

  const ai = await groundedJsonCompletion({
    system:
      "You are an academic writing assistant helping plan (not write) a " +
      "publication. Given a research contribution summary, identify what " +
      "methodology and validation work is still missing before this could " +
      'be submitted, and draft a short abstract. Respond with strict JSON: ' +
      '{"abstractDraft":string,"methodologyRequirements":string,' +
      '"validationRequirements":string,"missingWork":string,"readinessScore":number(0-100),' +
      '"aiAssistanceDisclosure":string}. readinessScore must reflect genuine gaps, not optimism.',
    user: `Title: ${contribution.title}\nMechanism: ${contribution.mechanismSummary ?? "(none)"}\nNovelty: ${contribution.noveltyStatement ?? "(none)"}\nLimitations: ${contribution.limitations ?? "(none)"}`,
  });

  const [row] = await db
    .insert(publicationCandidatesTable)
    .values({
      id: newId("pub"),
      workingTitle: opts.workingTitle ?? contribution.title,
      contributionId: contribution.id,
      publicationType: opts.publicationType ?? DEFAULT_PUBLICATION_TYPE,
      supportingInventionIds: links.map((l) => l.inventionId),
      evidenceIds: contribution.evidenceIds ?? [],
      abstractDraft: (ai?.abstractDraft as string) ?? undefined,
      methodologyRequirements:
        (ai?.methodologyRequirements as string) ??
        "AI drafting unavailable — founder must specify methodology requirements manually.",
      validationRequirements:
        (ai?.validationRequirements as string) ??
        "AI drafting unavailable — founder must specify validation requirements manually.",
      missingWork: (ai?.missingWork as string) ?? "Not yet assessed.",
      readinessScore: (ai?.readinessScore as number) ?? 0,
      aiAssistanceDisclosure:
        (ai?.aiAssistanceDisclosure as string) ??
        "This draft's methodology/validation/abstract fields were AI-assisted where noted; all factual claims must be founder-verified before submission.",
      createdBy: opts.createdBy,
    })
    .returning();

  await recordAuditEvent({
    actorUserId: opts.createdBy,
    action: "publication_candidate.created",
    entityType: "publication_candidate",
    entityId: row.id,
    metadata: { trigger: opts.trigger },
  });

  return { candidate: row, created: true };
}
