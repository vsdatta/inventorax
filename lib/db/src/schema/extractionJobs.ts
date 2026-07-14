import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sourcesTable } from "./sources";

// Resumable/retryable job that turns a raw source into extracted text chunks
// and, where applicable, invention candidates.
export const extractionJobsTable = pgTable("extraction_jobs", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => sourcesTable.id),
  status: text("status").notNull().default("queued"), // queued|running|succeeded|failed
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  resultSummary: jsonb("result_summary"), // { chunkCount, candidateCount, warnings }
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertExtractionJobSchema = createInsertSchema(
  extractionJobsTable,
).omit({ createdAt: true });
export type InsertExtractionJob = z.infer<typeof insertExtractionJobSchema>;
export type ExtractionJob = typeof extractionJobsTable.$inferSelect;
