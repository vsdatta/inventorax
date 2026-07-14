import { Router, type IRouter, type Request, type Response } from "express";
import { PreviewCloudLinkBody, ImportCloudLinkBody } from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import {
  previewCloudLink,
  importCloudLink,
  ScopeEscalationRequiredError,
  LinkNotImportableError,
} from "../lib/cloudLinks";

const router: IRouter = Router();

router.post(
  "/cloud-links/preview",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = PreviewCloudLinkBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const preview = await previewCloudLink(parsed.data.url);
      res.json(preview);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(400).json({ error: message });
    }
  },
);

router.post(
  "/cloud-links/import",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = ImportCloudLinkBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const outcome = await importCloudLink({
        userId: req.userId as string,
        url: parsed.data.url,
        confirmScopeEscalation: parsed.data.confirmScopeEscalation,
      });
      res.status(201).json(outcome);
    } catch (error) {
      if (error instanceof ScopeEscalationRequiredError) {
        res.status(403).json({ error: "scope_escalation_required", scopeEscalation: error.info });
        return;
      }
      if (error instanceof LinkNotImportableError) {
        res.status(400).json({ error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      res.status(404).json({ error: message });
    }
  },
);

export default router;
