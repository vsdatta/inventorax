import { Router, type IRouter, type Request, type Response } from "express";
import { and, desc, eq, gte, inArray, isNull, isNotNull } from "drizzle-orm";
import { db, notificationsTable, type NotificationEventType } from "@workspace/db";
import { ListNotificationsQueryParams } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

function toArrayParam(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

/**
 * GET /notifications — always scoped to the calling user's own recipient
 * rows. Recipients were decided once, at emit time (see
 * jobNotifications.ts), based on role — this route never re-checks role,
 * it just returns whatever rows exist for req.userId. That is the whole of
 * this feature's workspace isolation: no cross-user leakage is possible
 * because the WHERE clause is always `recipientUserId = req.userId`.
 */
router.get("/notifications", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const parsed = ListNotificationsQueryParams.safeParse({
    ...req.query,
    eventType: toArrayParam(req.query.eventType),
  });
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { eventType, projectId, status, since, limit } = parsed.data;
  const userId = req.userId as string;

  const conditions = [eq(notificationsTable.recipientUserId, userId)];
  if (eventType && eventType.length > 0) {
    conditions.push(inArray(notificationsTable.eventType, eventType as NotificationEventType[]));
  }
  if (projectId) conditions.push(eq(notificationsTable.projectId, projectId));
  if (since) conditions.push(gte(notificationsTable.createdAt, since));
  if (status === "unread") {
    conditions.push(isNull(notificationsTable.seenAt));
    conditions.push(isNull(notificationsTable.dismissedAt));
  } else if (status === "read") {
    conditions.push(isNotNull(notificationsTable.seenAt));
    conditions.push(isNull(notificationsTable.dismissedAt));
  } else if (status === "dismissed") {
    conditions.push(isNotNull(notificationsTable.dismissedAt));
  } else {
    // Default (no status filter, or "all" minus dismissed for the normal
    // feed): dismissed items are hidden unless explicitly requested, per
    // the "Do not mix dismissed items into the default feed" rule.
    if (status !== "all") conditions.push(isNull(notificationsTable.dismissedAt));
  }

  const rows = await db
    .select()
    .from(notificationsTable)
    .where(and(...conditions))
    .orderBy(desc(notificationsTable.createdAt))
    .limit(limit ?? 50);
  res.json(rows);
});

router.get("/notifications/summary", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.userId as string;
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(eq(notificationsTable.recipientUserId, userId));

  const active = rows.filter((r) => !r.dismissedAt);
  res.json({
    unread: active.filter((r) => !r.seenAt).length,
    completed: active.filter((r) => r.eventType === "ANALYSIS_COMPLETED").length,
    warnings: active.filter((r) => r.eventType === "ANALYSIS_COMPLETED_WITH_WARNINGS").length,
    failed: active.filter((r) => r.eventType === "ANALYSIS_FAILED").length,
    reviewRequired: active.filter((r) => r.eventType === "FOUNDER_REVIEW_REQUIRED").length,
    dismissed: rows.filter((r) => r.dismissedAt).length,
  });
});

router.post("/notifications/:id/read", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.userId as string;
  const [row] = await db
    .update(notificationsTable)
    .set({ seenAt: new Date() })
    .where(and(eq(notificationsTable.id, String(req.params.id)), eq(notificationsTable.recipientUserId, userId), isNull(notificationsTable.seenAt)))
    .returning();
  if (row) {
    res.json(row);
    return;
  }
  // Already seen, or not owned — distinguish so callers get a real 404
  // instead of a silent no-op when the id simply isn't theirs.
  const [existing] = await db
    .select()
    .from(notificationsTable)
    .where(and(eq(notificationsTable.id, String(req.params.id)), eq(notificationsTable.recipientUserId, userId)));
  if (existing) {
    res.json(existing);
    return;
  }
  res.status(404).json({ error: "Notification not found" });
});

router.post("/notifications/mark-all-read", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.userId as string;
  const rows = await db
    .update(notificationsTable)
    .set({ seenAt: new Date() })
    .where(and(eq(notificationsTable.recipientUserId, userId), isNull(notificationsTable.seenAt)))
    .returning();
  res.json({ updated: rows.length });
});

router.post("/notifications/:id/dismiss", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.userId as string;
  const [row] = await db
    .update(notificationsTable)
    .set({ dismissedAt: new Date(), seenAt: new Date() })
    .where(and(eq(notificationsTable.id, String(req.params.id)), eq(notificationsTable.recipientUserId, userId)))
    .returning();
  if (!row) {
    res.status(404).json({ error: "Notification not found" });
    return;
  }
  res.json(row);
});

router.post("/notifications/:id/reopen", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.userId as string;
  const [row] = await db
    .update(notificationsTable)
    .set({ dismissedAt: null })
    .where(and(eq(notificationsTable.id, String(req.params.id)), eq(notificationsTable.recipientUserId, userId)))
    .returning();
  if (!row) {
    res.status(404).json({ error: "Notification not found" });
    return;
  }
  res.json(row);
});

export default router;
