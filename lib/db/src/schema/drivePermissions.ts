import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Readiness scaffolding for a future broader-scope Drive connection. Storing
// preferences now lets the Drive Permissions page show a real dry-run
// preview using the CURRENT drive.file-scoped connection, without requesting
// or activating any new OAuth scope automatically (that step requires
// explicit founder approval per the Phase 3 execution policy).
export const driveSyncPreferencesTable = pgTable("drive_sync_preferences", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  currentScope: text("current_scope").array().notNull(),
  requestedScope: text("requested_scope").array(),
  folderSelection: jsonb("folder_selection"), // [{ id, name }] once broader scope exists
  syncExclusions: text("sync_exclusions").array(),
  consentGiven: text("consent_given").notNull().default("no"), // yes|no
  consentAt: timestamp("consent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertDriveSyncPreferencesSchema = createInsertSchema(
  driveSyncPreferencesTable,
).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertDriveSyncPreferences = z.infer<typeof insertDriveSyncPreferencesSchema>;
export type DriveSyncPreferences = typeof driveSyncPreferencesTable.$inferSelect;
