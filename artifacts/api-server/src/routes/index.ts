import { Router, type IRouter } from "express";
import healthRouter from "./health";
import storageRouter from "./storage";
import meRouter from "./me";
import sourcesRouter from "./sources";
import projectsRouter from "./projects";
import candidatesRouter from "./candidates";
import inventionsRouter from "./inventions";
import evidenceRouter from "./evidence";
import reconciliationRouter from "./reconciliation";
import auditEventsRouter from "./auditEvents";
import exportsRouter from "./exports";
import knowledgeGraphRouter from "./knowledgeGraph";
import driveRouter from "./drive";

const router: IRouter = Router();

router.use(healthRouter);
router.use(storageRouter);
router.use(meRouter);
router.use(sourcesRouter);
router.use(projectsRouter);
router.use(candidatesRouter);
router.use(inventionsRouter);
router.use(evidenceRouter);
router.use(reconciliationRouter);
router.use(auditEventsRouter);
router.use(exportsRouter);
router.use(knowledgeGraphRouter);
router.use(driveRouter);

export default router;
