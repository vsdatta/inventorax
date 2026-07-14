import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, driveSyncPreferencesTable, sourcesTable } from "@workspace/db";
import { UpdateDrivePermissionPreferencesBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { newId } from "../lib/ids";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

// The connected Google Drive connector is drive.file scope only — the app
// can only see files a user has explicitly opened/shared with it, not
// browse a whole Drive. This endpoint is a readiness/explanation surface
// for a FUTURE broader-scope connection; it never requests or activates a
// new OAuth scope itself (that always requires an explicit, separate
// founder-approved step outside this deploy).
router.get(
  "/drive-permissions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const [prefs] = await db
      .select()
      .from(driveSyncPreferencesTable)
      .where(eq(driveSyncPreferencesTable.userId, req.userId as string));

    const importedFromDrive = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.origin, "google_drive"));

    res.json({
      currentScope: prefs?.currentScope ?? ["drive.file"],
      requestedScope: prefs?.requestedScope ?? null,
      folderSelection: prefs?.folderSelection ?? null,
      syncExclusions: prefs?.syncExclusions ?? [],
      consentGiven: prefs?.consentGiven ?? "no",
      consentAt: prefs?.consentAt ?? null,
      dryRunPreview: {
        filesVisibleUnderCurrentScope: importedFromDrive.length,
        explanation:
          `Under the current drive.file scope, InventoraX can only see the ${importedFromDrive.length} ` +
          "file(s) you've explicitly opened or shared with it — it cannot browse your Drive. " +
          "A broader (readonly or full drive) scope would let it list and import an entire folder " +
          "automatically, but requesting that scope requires your explicit approval and a new " +
          "Google OAuth consent screen — nothing here activates it.",
      },
    });
  },
);

router.put(
  "/drive-permissions",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = UpdateDrivePermissionPreferencesBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const [existing] = await db
      .select()
      .from(driveSyncPreferencesTable)
      .where(eq(driveSyncPreferencesTable.userId, req.userId as string));

    let row;
    if (existing) {
      [row] = await db
        .update(driveSyncPreferencesTable)
        .set({
          requestedScope: parsed.data.requestedScope ?? existing.requestedScope,
          syncExclusions: parsed.data.syncExclusions ?? existing.syncExclusions,
          consentGiven: parsed.data.consentGiven ?? existing.consentGiven,
          consentAt: parsed.data.consentGiven === "yes" ? new Date() : existing.consentAt,
        })
        .where(eq(driveSyncPreferencesTable.id, existing.id))
        .returning();
    } else {
      [row] = await db
        .insert(driveSyncPreferencesTable)
        .values({
          id: newId("drivepref"),
          userId: req.userId as string,
          currentScope: ["drive.file"],
          requestedScope: parsed.data.requestedScope ?? null,
          syncExclusions: parsed.data.syncExclusions ?? [],
          consentGiven: parsed.data.consentGiven ?? "no",
          consentAt: parsed.data.consentGiven === "yes" ? new Date() : null,
        })
        .returning();
    }

    await recordAuditEvent({
      actorUserId: req.userId,
      action: "drive_permissions.preferences_updated",
      entityType: "drive_sync_preferences",
      entityId: row.id,
    });

    res.json({
      currentScope: row.currentScope,
      requestedScope: row.requestedScope,
      folderSelection: row.folderSelection,
      syncExclusions: row.syncExclusions,
      consentGiven: row.consentGiven,
      consentAt: row.consentAt,
    });
  },
);

export default router;
