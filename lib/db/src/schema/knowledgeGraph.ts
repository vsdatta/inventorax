import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// The full node taxonomy from the InventraX knowledge-graph rule:
// Projects -> Repositories -> Files -> Classes -> Functions -> Mechanisms ->
// Inventions -> Research Contributions -> Books -> Patent Families ->
// Publications -> Dissertation Chapters -> Commercial Products.
// Not every node type has its own table yet (e.g. classes/functions/books);
// entity_links can reference them by a stable string id supplied by whatever
// process discovers them (extraction, forensic audit, manual entry) even
// before a dedicated table exists, so the graph rule is satisfiable
// incrementally without a schema migration per new node type.
export const KNOWLEDGE_GRAPH_ENTITY_TYPES = [
  "project",
  "repository",
  "file",
  "class",
  "function",
  "mechanism",
  "invention",
  "candidate",
  "research_contribution",
  "book",
  "patent_family",
  "publication",
  "dissertation_chapter",
  "commercial_product",
  "source",
] as const;

export const KNOWLEDGE_GRAPH_RELATIONS = [
  "contains",
  "implements",
  "derived_from",
  "evidences",
  "cites",
  "part_of",
  "supersedes",
  "duplicates",
  "related_to",
] as const;

// Generic, append-friendly edge table so any two nodes in the InventraX
// knowledge graph can be connected without a schema change. Edges are
// evidence-linkable via notes but are not themselves evidence — provenance
// still lives on evidence_items.
export const entityLinksTable = pgTable("entity_links", {
  id: text("id").primaryKey(),
  sourceType: text("source_type").notNull(),
  sourceId: text("source_id").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id").notNull(),
  relation: text("relation").notNull(),
  notes: text("notes"),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertEntityLinkSchema = createInsertSchema(
  entityLinksTable,
).omit({ id: true, createdAt: true });
export type InsertEntityLink = z.infer<typeof insertEntityLinkSchema>;
export type EntityLink = typeof entityLinksTable.$inferSelect;
