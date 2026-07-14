import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { projectsTable } from "./projects";

/** One processed entry's outcome within a checkpointed batch. */
export interface BatchItemResult {
  path: string;
  sha256?: string;
  textSample?: string;
  dbApiSignals?: string[];
}

// Checkpoint ledger for the batched/resumable project-audit pipeline. One
// row per (projectId, phase, batchIndex). A crash mid-run resumes by
// skipping batches already marked "succeeded" here rather than redoing the
// whole archive from scratch.
export const projectBatchesTable = pgTable("project_batches", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projectsTable.id),
  phase: text("phase").notNull(),
  batchIndex: integer("batch_index").notNull(),
  status: text("status").notNull().default("queued"), // queued|running|succeeded|failed
  itemStart: integer("item_start").notNull(),
  itemEnd: integer("item_end").notNull(),
  processedCount: integer("processed_count").notNull().default(0),
  // Per-item outcomes for this batch (path -> sha256 / extracted text
  // sample / db-api signals). Persisted so a resumed run can skip re-fetching
  // and re-hashing an already-succeeded batch's content entirely, instead of
  // just skipping the checkpoint write and redoing the I/O.
  results: jsonb("results").$type<BatchItemResult[]>(),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertProjectBatchSchema = createInsertSchema(
  projectBatchesTable,
).omit({ createdAt: true });
export type InsertProjectBatch = z.infer<typeof insertProjectBatchSchema>;
export type ProjectBatch = typeof projectBatchesTable.$inferSelect;
