import { bigint, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

// Every file ingested into the system: registry markdown, CSV ledger, books,
// patents, source code archives, DOCX/PDF, etc. This is the canonical
// evidence root — everything else in the system traces back to a source.
export const sourcesTable = pgTable("sources", {
  id: text("id").primaryKey(), // uuid
  uploadedBy: text("uploaded_by")
    .notNull()
    .references(() => usersTable.id),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  sha256: text("sha256").notNull(),
  objectPath: text("object_path").notNull(), // path in object storage
  sourceType: text("source_type").notNull(), // markdown|csv|txt|json|yaml|docx|pdf|zip|code|other
  // canonical | registry_import | csv_ledger_import | upload | google_drive
  origin: text("origin").notNull().default("upload"),
  status: text("status").notNull().default("uploaded"), // uploaded|processing|processed|failed
  ingestNotes: text("ingest_notes"),
  // Provenance receipt for sources pulled from an external corpus (currently
  // Google Drive). Null for direct uploads. Shape:
  // { provider: "google_drive", fileId, webViewLink, md5Checksum,
  //   modifiedTime, syncedAt }
  driveMetadata: jsonb("drive_metadata"),
  // Provenance receipt for sources pulled from any other external corpus
  // link (currently GitHub/git repositories; Replit export links carry only
  // guidance metadata since there is no programmatic export endpoint).
  // Shape varies by origin, e.g. for "github":
  // { provider: "github", owner, repo, ref, commitSha, htmlUrl, fetchedAt }.
  originMetadata: jsonb("origin_metadata"),
  // ephemeral: raw bytes are deleted once processing succeeds, keeping only
  // derived intelligence. retained: raw bytes are kept indefinitely.
  retentionMode: text("retention_mode").notNull().default("ephemeral"), // ephemeral|retained
  rawDeletedAt: timestamp("raw_deleted_at", { withTimezone: true }),
  // Deletion receipt proving what was deleted and why, e.g.
  // { sha256, objectPath, deletedAt, reason }. Null until deleted.
  rawDeletionReceipt: jsonb("raw_deletion_receipt"),
  lastAnalyzedAt: timestamp("last_analyzed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertSourceSchema = createInsertSchema(sourcesTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertSource = z.infer<typeof insertSourceSchema>;
export type Source = typeof sourcesTable.$inferSelect;
