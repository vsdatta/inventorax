import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { UpdateUserRoleParams, UpdateUserRoleBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { requireRole } from "../middlewares/requireRole";
import { recordAuditEvent } from "../lib/audit";

const router: IRouter = Router();

router.get(
  "/users",
  requireAuth,
  requireRole(["ADMIN"]),
  async (_req: Request, res: Response): Promise<void> => {
    const rows = await db.select().from(usersTable);
    res.json(rows);
  },
);

// Founder-reserved: role escalation/demotion is one of the actions the
// InventoraX authorization matrix explicitly keeps FOUNDER-only, since an
// ADMIN granting themselves FOUNDER would defeat the whole review model.
router.patch(
  "/users/:id/role",
  requireAuth,
  requireRole([]),
  async (req: Request, res: Response): Promise<void> => {
    if (req.userRole !== "FOUNDER") {
      res.status(403).json({ error: "Only FOUNDER may change user roles" });
      return;
    }
    const params = UpdateUserRoleParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const body = UpdateUserRoleBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const [updated] = await db
      .update(usersTable)
      .set({ role: body.data.role })
      .where(eq(usersTable.id, params.data.id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    await recordAuditEvent({
      actorUserId: req.userId,
      action: "user.role_changed",
      entityType: "user",
      entityId: updated.id,
      metadata: { newRole: body.data.role },
    });
    res.json(updated);
  },
);

export default router;
