import { boolean, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// A named external corpus/body-of-work (Orgenyx, LIFYNX, AAIU, etc.) declared
// as part of the 346+ reconciliation effort. Rows here track the *declared*
// baseline count documented in CORPUS_SOURCE_ACQUISITION_CHECKLIST.md,
// independent of whether any item-level invention/source records exist yet.
// Per the no-fabrication rule: a portfolio with declaredCount=123 and no
// imported items yet is represented honestly as "123 declared / 0 imported",
// never backfilled with placeholder rows to look reconciled.
export const portfoliosTable = pgTable("portfolios", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  // Documented baseline count, e.g. 116 for AegisLayer. Null when no count
  // has been documented yet (e.g. "not yet quantified" portfolios).
  declaredCount: integer("declared_count"),
  // False when declaredCount is a placeholder/estimate rather than a
  // confirmed figure from a canonical registry or the continuation prompt.
  declaredCountConfirmed: boolean("declared_count_confirmed")
    .notNull()
    .default(false),
  // Free-text notes on relationships to other portfolios that must NOT be
  // inferred automatically, e.g. "Distinct from RYVYNX-SC; do not merge" or
  // "Separate 12-invention family from Praesora despite similar numbering".
  relationshipNotes: text("relationship_notes"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertPortfolioSchema = createInsertSchema(portfoliosTable).omit(
  { createdAt: true, updatedAt: true },
);
export type InsertPortfolio = z.infer<typeof insertPortfolioSchema>;
export type Portfolio = typeof portfoliosTable.$inferSelect;
