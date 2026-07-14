import { eq } from "drizzle-orm";
import { db, sourcesTable, type Source } from "@workspace/db";
import { ObjectStorageService } from "./objectStorage";
import { recordAuditEvent } from "./audit";
import { logger } from "./logger";

const storageService = new ObjectStorageService();

export interface DeletionReceipt {
  sha256: string;
  objectPath: string;
  deletedAt: string;
  reason: string;
}

/**
 * If a source is ephemeral (the default), permanently deletes its raw
 * bytes from object storage and records a deletion receipt on the source
 * row plus an audit event. Retained sources are left untouched. Any
 * derived intelligence (extracted text samples, candidates, evidence)
 * already lives in Postgres and survives this deletion.
 *
 * Idempotent — safe to call more than once for the same source.
 */
export async function cleanupRawIfEphemeral(
  source: Source,
  reason: string,
): Promise<void> {
  if (source.retentionMode === "retained") return;
  if (source.rawDeletedAt) return; // already cleaned up

  try {
    await storageService.deleteObjectEntity(source.objectPath);
  } catch (error) {
    logger.warn(
      { err: error, sourceId: source.id },
      "raw object deletion failed; leaving source retention state unchanged",
    );
    return;
  }

  const receipt: DeletionReceipt = {
    sha256: source.sha256,
    objectPath: source.objectPath,
    deletedAt: new Date().toISOString(),
    reason,
  };

  await db
    .update(sourcesTable)
    .set({ rawDeletedAt: new Date(), rawDeletionReceipt: receipt })
    .where(eq(sourcesTable.id, source.id));

  await recordAuditEvent({
    action: "source.raw_deleted",
    entityType: "source",
    entityId: source.id,
    metadata: receipt,
  });
}
