import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Local mirror of the Clerk user, JIT-provisioned on first authenticated request.
export const usersTable = pgTable("users", {
  id: text("id").primaryKey(), // Clerk user id
  email: text("email").notNull(),
  name: text("name"),
  // FOUNDER|ADMIN|RESEARCH_REVIEWER|PATENT_REVIEWER|ACADEMIC_REVIEWER|CONTRIBUTOR|VIEWER
  // (see roles.ts). Phase 2 used lowercase "founder"/"reviewer" — migrated
  // to uppercase in the Phase 3 data migration; loadRole() also
  // upper-cases defensively so older rows never silently fail auth.
  role: text("role").notNull().default("FOUNDER"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertUserSchema = createInsertSchema(usersTable).omit({
  createdAt: true,
});
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
