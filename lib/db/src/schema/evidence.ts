import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { sourcesTable } from "./sources";

// Grounding link between an invention/candidate and the exact source
// location it was derived from. Every claim in the system must be traceable
// to at least one evidence item.
export const evidenceItemsTable = pgTable("evidence_items", {
  id: text("id").primaryKey(),
  inventionId: text("invention_id"),
  candidateId: text("candidate_id"),
  sourceId: text("source_id")
    .notNull()
    .references(() => sourcesTable.id),
  locator: jsonb("locator"), // { page, line, chunkIndex, sheet, cell }
  excerpt: text("excerpt").notNull(),
  sourceSha256: text("source_sha256").notNull(), // hash of source at capture time
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertEvidenceItemSchema = createInsertSchema(
  evidenceItemsTable,
).omit({ createdAt: true });
export type InsertEvidenceItem = z.infer<typeof insertEvidenceItemSchema>;
export type EvidenceItem = typeof evidenceItemsTable.$inferSelect;
