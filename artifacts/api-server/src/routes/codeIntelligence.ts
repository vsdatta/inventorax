import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import {
  db,
  codeSymbolsTable,
  architectureComponentsTable,
  type CodeSymbol,
  type ArchitectureComponent,
} from "@workspace/db";
import {
  GetProjectCodeSymbolsParams,
  GetProjectArchitectureMapParams,
  ExportProjectArchitectureMapParams,
} from "@workspace/api-zod";
import { requireAuth } from "../middlewares/requireAuth";
import { toCsv, toMarkdownTable, toDot, toMermaid } from "../lib/exportGenerators";

const router: IRouter = Router();

type EnrichedComponent = ArchitectureComponent & { evidenceSymbols: CodeSymbol[] };

async function loadEnrichedArchitectureMap(projectId: string): Promise<EnrichedComponent[]> {
  const [components, symbols] = await Promise.all([
    db
      .select()
      .from(architectureComponentsTable)
      .where(eq(architectureComponentsTable.projectId, projectId)),
    db
      .select()
      .from(codeSymbolsTable)
      .where(eq(codeSymbolsTable.projectId, projectId)),
  ]);
  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  return components.map((c) => ({
    ...c,
    evidenceSymbols: (c.evidenceSymbolIds ?? [])
      .map((id) => symbolById.get(id))
      .filter((s): s is CodeSymbol => Boolean(s)),
  }));
}

/**
 * Derives basic component-to-component relationships (edges) from data
 * that already exists — two components are considered related if their
 * evidence symbols cite the same file. This stays grounded in real
 * extraction data rather than inventing a relationship taxonomy: it's
 * a "these two areas touch the same file" signal, not a claim about
 * call direction, data flow, or event ordering.
 */
function deriveArchitectureEdges(
  components: EnrichedComponent[],
): { from: string; to: string; sharedFiles: string[] }[] {
  const filesByComponent = new Map<string, Set<string>>(
    components.map((c) => [c.id, new Set(c.evidenceSymbols.map((s) => s.filePath))]),
  );
  const edges: { from: string; to: string; sharedFiles: string[] }[] = [];
  for (let i = 0; i < components.length; i++) {
    for (let j = i + 1; j < components.length; j++) {
      const a = components[i];
      const b = components[j];
      const filesA = filesByComponent.get(a.id) ?? new Set<string>();
      const filesB = filesByComponent.get(b.id) ?? new Set<string>();
      const shared = [...filesA].filter((f) => filesB.has(f));
      if (shared.length > 0) {
        edges.push({ from: a.id, to: b.id, sharedFiles: shared });
      }
    }
  }
  return edges;
}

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
    const enriched = await loadEnrichedArchitectureMap(params.data.id);
    res.json(enriched);
  },
);

router.get(
  "/projects/:id/architecture-map/export/:format",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const params = ExportProjectArchitectureMapParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const { id, format } = params.data;
    const enriched = await loadEnrichedArchitectureMap(id);
    const edges = deriveArchitectureEdges(enriched);
    const filenameBase = `architecture-map-${id}`;

    if (format === "json") {
      res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.json"`);
      res.status(200).json({
        projectId: id,
        components: enriched,
        edges,
      });
      return;
    }

    const flatRows = enriched.map((c) => ({
      id: c.id,
      layer: c.layer,
      name: c.name,
      description: c.description,
      evidenceSymbolNames: c.evidenceSymbols.map((s) => s.name).join("; "),
      evidenceFiles: [...new Set(c.evidenceSymbols.map((s) => s.filePath))].join("; "),
    }));

    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.csv"`);
      res.status(200).send(toCsv(flatRows));
      return;
    }

    if (format === "dot" || format === "mermaid") {
      const nodes = enriched.map((c) => ({ id: c.id, label: c.name, group: c.layer }));
      const diagramEdges = edges.map((e) => ({
        from: e.from,
        to: e.to,
        label: e.sharedFiles.length === 1 ? e.sharedFiles[0] : `${e.sharedFiles.length} shared files`,
      }));
      const title = `Architecture map — project ${id}`;

      if (format === "dot") {
        res.setHeader("Content-Type", "text/vnd.graphviz");
        res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.dot"`);
        res.status(200).send(toDot({ title, nodes, edges: diagramEdges }));
        return;
      }

      res.setHeader("Content-Type", "text/plain");
      res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.mmd"`);
      res.status(200).send(toMermaid({ title, nodes, edges: diagramEdges }));
      return;
    }

    // format === "md"
    const edgeLines = edges.length
      ? edges
          .map((e) => {
            const from = enriched.find((c) => c.id === e.from)?.name ?? e.from;
            const to = enriched.find((c) => c.id === e.to)?.name ?? e.to;
            return `- **${from}** ↔ **${to}** (shared: ${e.sharedFiles.join(", ")})`;
          })
          .join("\n")
      : "_No shared-file relationships detected between components._";
    const markdown = [
      `# Architecture map export`,
      "",
      `Project: ${id}`,
      "",
      `## Components (${enriched.length})`,
      "",
      toMarkdownTable(flatRows),
      "",
      `## Relationships (derived from shared evidence files)`,
      "",
      edgeLines,
      "",
    ].join("\n");
    res.setHeader("Content-Type", "text/markdown");
    res.setHeader("Content-Disposition", `attachment; filename="${filenameBase}.md"`);
    res.status(200).send(markdown);
  },
);

export default router;
