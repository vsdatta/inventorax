import type { NextFunction, Request, Response } from "express";
import { getAuth } from "@clerk/express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isTestAuthAllowed, testAuth } from "./testAuth";

// Extends Express's Request with the JIT-provisioned local user id.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

/**
 * Requires a valid Clerk session and just-in-time provisions a local user
 * row mirroring the Clerk identity. Everything in this system is
 * private-by-default: there is no public write path.
 *
 * Test escape hatch: when `NODE_ENV=test` AND the request carries the
 * `x-test-auth: 1` header, delegate to the seeded-user test-auth strategy
 * instead of talking to Clerk (see `testAuth.ts`). This is doubly
 * fail-closed — `isTestAuthAllowed()` re-checks `NODE_ENV` and the header
 * must be explicitly present, so normal requests (including in a
 * misconfigured non-test env) always go through the real Clerk path below.
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (isTestAuthAllowed() && req.header("x-test-auth") === "1") {
    await testAuth(req, res, next);
    return;
  }

  const auth = getAuth(req);
  const userId = auth?.userId;
  if (!userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const claims = auth.sessionClaims as
    | { email?: string; name?: string }
    | undefined;

  const [existing] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  if (!existing) {
    await db
      .insert(usersTable)
      .values({
        id: userId,
        email: claims?.email ?? `${userId}@unknown.local`,
        name: claims?.name ?? null,
      })
      .onConflictDoNothing();
  }

  req.userId = userId;
  next();
}
