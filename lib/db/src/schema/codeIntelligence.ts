import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Phase 4 code intelligence: grounded, citable records extracted from a
// project's retained text samples during the MECHANISM_EXTRACTION phase of
// the audit pipeline (see projectAudit.ts). Mirrors the extraction pattern
// already used for invention candidates — every row must cite a real file +
// excerpt from the corpus, and the extractor returns an empty array (never
// a fabricated one) when there is no AI key or no text samples available.

export const CODE_SYMBOL_TYPES = [
  "module",
  "class",
  "function",
  "component",
  "api_endpoint",
  "db_schema",
  // IP-relevant categories: distinct symbol types a founder may want called
  // out separately from generic functions/classes when they're actually
  // present in the source (never fabricated when absent — see
  // extractCodeSymbols() in projectAudit.ts for the no-fabrication contract).
  "queue",
  "event",
  "workflow_state_machine",
  "policy_engine",
  "ai_agent",
  "tool_call",
  "deployment",
  "other",
] as const;

export const codeSymbolsTable = pgTable(
  "code_symbols",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    sourceId: text("source_id"),
    filePath: text("file_path").notNull(),
    symbolType: text("symbol_type").notNull().default("other"),
    name: text("name").notNull(),
    description: text("description").notNull(),
    excerpt: text("excerpt").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // GET /projects computes a per-project codeSymbolCount via a
    // count(*)-grouped subquery over this column for every request; without
    // an index that was a full table scan and got measurably slower as
    // symbols accumulated (observed 8-28s responses). See projects.ts
    // withCodeSymbolCounts().
    index("code_symbols_project_id_idx").on(table.projectId),
  ],
);

export const ARCHITECTURE_LAYERS = [
  "frontend",
  "backend",
  "database",
  "integration",
  "infra",
  "other",
] as const;

export const architectureComponentsTable = pgTable("architecture_components", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  layer: text("layer").notNull().default("other"),
  name: text("name").notNull(),
  description: text("description").notNull(),
  // References codeSymbolsTable.id — the grounded evidence this grouping is
  // based on. Never populated with symbol ids that weren't actually
  // extracted for this project.
  evidenceSymbolIds: text("evidence_symbol_ids").array(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertCodeSymbolSchema = createInsertSchema(codeSymbolsTable).omit({ id: true, createdAt: true });
export const insertArchitectureComponentSchema = createInsertSchema(architectureComponentsTable).omit({ id: true, createdAt: true });

export type CodeSymbol = typeof codeSymbolsTable.$inferSelect;
export type ArchitectureComponent = typeof architectureComponentsTable.$inferSelect;
export type InsertCodeSymbol = z.infer<typeof insertCodeSymbolSchema>;
export type InsertArchitectureComponent = z.infer<typeof insertArchitectureComponentSchema>;
