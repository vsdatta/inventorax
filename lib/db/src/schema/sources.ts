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
