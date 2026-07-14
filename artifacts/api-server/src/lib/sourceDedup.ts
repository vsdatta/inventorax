import { eq } from "drizzle-orm";
import { db, sourcesTable, type Source } from "@workspace/db";

/** Finds a still-relevant existing source with the same content hash, so
 * re-importing the same bytes offers an "update" instead of a duplicate
 * row. Ignores rows whose raw bytes were already deleted (ephemeral
 * retention) — those genuinely need a fresh upload/import. */
export async function findExistingSourceBySha256(
  sha256: string,
): Promise<Source | null> {
  const [existing] = await db
    .select()
    .from(sourcesTable)
    .where(eq(sourcesTable.sha256, sha256))
    .limit(1);
  return existing ?? null;
}
