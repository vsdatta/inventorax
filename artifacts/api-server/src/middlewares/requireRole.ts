import type { NextFunction, Request, Response } from "express";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { Role } from "@workspace/db";

// Cheap per-request lookup — the users table is tiny (one founder + a
// handful of reviewers), so no caching layer is needed yet.
export async function loadRole(userId: string): Promise<Role> {
  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  const raw = user?.role?.toUpperCase();
  return (raw as Role | undefined) ?? "VIEWER";
}

/**
 * Restricts a route to one of `allowed` roles. Must run after requireAuth
 * (needs req.userId). FOUNDER is always implicitly allowed since it is the
 * apex role — every FOUNDER_ONLY_ACTIONS gate should list exactly
 * ["FOUNDER"] and nothing else.
 */
export function requireRole(allowed: Role[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const role = await loadRole(req.userId);
    req.userRole = role;
    if (role === "FOUNDER" || allowed.includes(role)) {
      next();
      return;
    }
    res.status(403).json({
      error: `Forbidden: this action requires one of [${allowed.join(", ")}], you have ${role}`,
    });
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userRole?: Role;
    }
  }
}
