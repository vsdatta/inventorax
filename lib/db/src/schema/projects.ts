import { bigint, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sourcesTable } from "./sources";

// A forensic audit subject — typically an uploaded ZIP of an existing
// Replit project / codebase. Static analysis only; nothing here executes
// uploaded code.
export const projectsTable = pgTable("projects", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => sourcesTable.id),
  name: text("name").notNull(),
  status: text("status").notNull().default("queued"), // queued|running|completed|failed
  fileCount: integer("file_count"),
  totalSizeBytes: bigint("total_size_bytes", { mode: "number" }),
  architectureSummary: jsonb("architecture_summary"), // { stack, layers, notes }
  dbApiMap: jsonb("db_api_map"), // { tables, endpoints }
  securityFindings: jsonb("security_findings"), // [{ severity, file, description }]
  duplicateMatches: jsonb("duplicate_matches"), // [{ inventionId, similarity, reason }]
  missingEvidence: jsonb("missing_evidence"), // [string]
  reportObjectPath: text("report_object_path"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertProjectSchema = createInsertSchema(projectsTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Project = typeof projectsTable.$inferSelect;
