import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const exportsTable = pgTable("exports", {
  id: text("id").primaryKey(),
  requestedBy: text("requested_by").notNull(),
  exportType: text("export_type").notNull(), // csv|json|md|docx
  scope: text("scope").notNull(), // invention_registry|project_audit|evidence_bundle
  scopeId: text("scope_id"), // e.g. project id, when scope is project-specific
  status: text("status").notNull().default("queued"), // queued|running|completed|failed
  objectPath: text("object_path"),
  error: text("error"),
  note: text("note"), // e.g. a warning that the generated report had no underlying data
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertExportSchema = createInsertSchema(exportsTable).omit({
  createdAt: true,
});
export type InsertExport = z.infer<typeof insertExportSchema>;
export type Export = typeof exportsTable.$inferSelect;
