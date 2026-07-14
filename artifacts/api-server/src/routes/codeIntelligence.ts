import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import { db, codeSymbolsTable, architectureComponentsTable } from "@workspace/db";
import { GetProjectCodeSymbolsParams, GetProjectArchitectureMapParams } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";

const router: IRouter = Router();

router.get(
  "/projects/:id/code-symbols",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectCodeSymbolsParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const rows = await db
      .select()
      .from(codeSymbolsTable)
      .where(eq(codeSymbolsTable.projectId, params.data.id));
    res.json(rows);
  },
);

router.get(
  "/projects/:id/architecture-map",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = GetProjectArchitectureMapParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const [components, symbols] = await Promise.all([
      db
        .select()
        .from(architectureComponentsTable)
        .where(eq(architectureComponentsTable.projectId, params.data.id)),
      db
        .select()
        .from(codeSymbolsTable)
        .where(eq(codeSymbolsTable.projectId, params.data.id)),
    ]);
    const symbolById = new Map(symbols.map((s) => [s.id, s]));
    const enriched = components.map((c) => ({
      ...c,
      evidenceSymbols: (c.evidenceSymbolIds ?? [])
        .map((id) => symbolById.get(id))
        .filter((s): s is (typeof symbols)[number] => Boolean(s)),
    }));
    res.json(enriched);
  },
);

export default router;
