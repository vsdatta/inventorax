import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const CITATION_LOCATOR_TYPES = [
  "pdf_page",
  "docx_paragraph",
  "markdown_heading",
  "csv_row",
  "spreadsheet_cell",
  "json_path",
  "code_file",
  "api_route",
  "db_schema",
  "screenshot",
  "image",
  "test",
  "deployment",
  "audit_report",
  "book_chapter",
  "web_source",
] as const;

// Canonical, machine-resolvable citation. Generated documents (publication
// plans, DOCX exports, dissertation chapters) must reference citation IDs,
// never free-text "see the file somewhere" references.
export const citationsTable = pgTable("citations", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  locatorType: text("locator_type").notNull(),
  locator: jsonb("locator").notNull(), // { page, paragraph, line, row, cell, path, ... }
  sourceId: text("source_id"),
  sourceVersion: text("source_version"),
  sourceSha256: text("source_sha256"),
  excerpt: text("excerpt"),
  linkUrl: text("link_url"),
  extractionDate: timestamp("extraction_date", { withTimezone: true }),
  validationStatus: text("validation_status").notNull().default("unverified"), // unverified|verified|broken
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertCitationSchema = createInsertSchema(citationsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertCitation = z.infer<typeof insertCitationSchema>;
export type Citation = typeof citationsTable.$inferSelect;
