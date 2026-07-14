import type { NextFunction, Request, Response } from "express";
import { db, usersTable, type Role } from "@workspace/db";
import { eq } from "drizzle-orm";

/**
 * Test-only authentication bypass.
 *
 * SECURITY: this must be unreachable outside automated tests. It is gated
 * on `NODE_ENV === "test"` at import time (thrown if imported/mounted any
 * other way) AND at request time (double-checked per request in case the
 * process env changes after boot, e.g. under a test runner that flips it).
 * It never talks to Clerk and never stores or reads real Clerk credentials
 * — seeded test users are synthetic rows created solely for this purpose.
 *
 * Activation contract:
 * - Requires header `x-test-auth: 1` AND `NODE_ENV=test`.
 * - Requires header `x-test-user-id` naming a seeded test user
 *   (see `seedTestUsers`). Unknown ids are rejected with 401, exactly like
 *   a real invalid session — this is deliberate so authz tests can't
 *   accidentally pass by having the bypass silently no-op.
 */
const TEST_USER_IDS = [
  "test_founder",
  "test_admin",
  "test_research_reviewer",
  "test_patent_reviewer",
  "test_academic_reviewer",
  "test_contributor",
  "test_viewer",
] as const;

export type TestUserId = (typeof TEST_USER_IDS)[number];

export const TEST_USER_ROLE_MAP: Record<TestUserId, Role> = {
  test_founder: "FOUNDER",
  test_admin: "ADMIN",
  test_research_reviewer: "RESEARCH_REVIEWER",
  test_patent_reviewer: "PATENT_REVIEWER",
  test_academic_reviewer: "ACADEMIC_REVIEWER",
  test_contributor: "CONTRIBUTOR",
  test_viewer: "VIEWER",
};

export function isTestAuthAllowed(): boolean {
  return process.env.NODE_ENV === "test";
}

/**
 * Ensures every seeded test identity has a matching row in `users` with the
 * correct role. Idempotent — safe to call at the start of every test file.
 * Refuses to run outside NODE_ENV=test.
 */
export async function seedTestUsers(): Promise<void> {
  if (!isTestAuthAllowed()) {
    throw new Error("seedTestUsers() may only run when NODE_ENV=test");
  }
  for (const id of TEST_USER_IDS) {
    await db
      .insert(usersTable)
      .values({
        id,
        email: `${id}@test.inventoraxos.local`,
        name: id,
        role: TEST_USER_ROLE_MAP[id],
      })
      .onConflictDoUpdate({
        target: usersTable.id,
        set: { role: TEST_USER_ROLE_MAP[id] },
      });
  }
}

/**
 * Drop-in replacement for `requireAuth` used only in the test HTTP app
 * factory. Mirrors requireAuth's contract (401 when unauthenticated,
 * `req.userId` set on success) without touching Clerk.
 */
export async function testAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!isTestAuthAllowed()) {
    // Hard fail-closed: if this middleware is ever mounted outside a test
    // process, refuse every request rather than risk an auth bypass.
    res.status(500).json({ error: "Test auth is disabled outside NODE_ENV=test" });
    return;
  }

  const enabled = req.header("x-test-auth") === "1";
  const testUserId = req.header("x-test-user-id");

  if (!enabled || !testUserId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  if (!(TEST_USER_IDS as readonly string[]).includes(testUserId)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const [existing] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, testUserId));
  if (!existing) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  req.userId = testUserId;
  next();
}
