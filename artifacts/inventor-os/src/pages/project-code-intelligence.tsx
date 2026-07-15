import { useGetProjectCodeSymbols, useGetProjectArchitectureMap } from '@workspace/api-client-react';
import type { CodeSymbol, ArchitectureComponent } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScanSearch, Download } from 'lucide-react';

const LAYER_COLOR: Record<string, string> = {
  frontend: 'bg-blue-50 text-blue-700 border-blue-200',
  backend: 'bg-green-50 text-green-700 border-green-200',
  database: 'bg-amber-50 text-amber-700 border-amber-200',
  integration: 'bg-purple-50 text-purple-700 border-purple-200',
  infra: 'bg-gray-50 text-gray-700 border-gray-200',
  other: 'bg-gray-50 text-gray-600 border-gray-200',
};

const LAYER_ORDER = ['frontend', 'backend', 'database', 'integration', 'infra', 'other'];
const LAYER_STROKE: Record<string, string> = {
  frontend: '#1d4ed8',
  backend: '#15803d',
  database: '#b45309',
  integration: '#7e22ce',
  infra: '#374151',
  other: '#4b5563',
};

function architectureExportUrl(projectId: string, format: 'json' | 'csv' | 'md' | 'dot' | 'mermaid'): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return `${base}api/projects/${projectId}/architecture-map/export/${format}`;
}

type EnrichedArchComponent = ArchitectureComponent & { evidenceSymbols?: CodeSymbol[] };

/**
 * Basic static node/edge diagram: components laid out in columns by layer,
 * with lines drawn between components that cite evidence in the same file
 * (the same "shared file" relationship signal used by the backend export).
 * Not an interactive graph editor — just enough to see the shape of the
 * architecture at a glance.
 */
function ArchitectureMapDiagram({ components }: { components: EnrichedArchComponent[] }) {
  const columnWidth = 190;
  const nodeHeight = 44;
  const rowGap = 16;
  const topPadding = 30;

  const columns = LAYER_ORDER.map((layer) => components.filter((c) => c.layer === layer)).filter(
    (col) => col.length > 0,
  );
  const usedLayers = LAYER_ORDER.filter((layer) => components.some((c) => c.layer === layer));
  const maxRows = Math.max(1, ...columns.map((c) => c.length));
  const width = Math.max(1, usedLayers.length) * columnWidth + 20;
  const height = topPadding + maxRows * (nodeHeight + rowGap) + 20;

  const positions = new Map<string, { x: number; y: number; layer: string }>();
  usedLayers.forEach((layer, colIndex) => {
    const colComponents = components.filter((c) => c.layer === layer);
    colComponents.forEach((c, rowIndex) => {
      positions.set(c.id, {
        x: colIndex * columnWidth + columnWidth / 2 + 10,
        y: topPadding + rowIndex * (nodeHeight + rowGap) + nodeHeight / 2,
        layer,
      });
    });
  });

  const edges: { from: string; to: string }[] = [];
  for (let i = 0; i < components.length; i++) {
    for (let j = i + 1; j < components.length; j++) {
      const a = components[i];
      const b = components[j];
      const filesA = new Set((a.evidenceSymbols ?? []).map((s) => s.filePath));
      const filesB = new Set((b.evidenceSymbols ?? []).map((s) => s.filePath));
      const shared = [...filesA].some((f) => filesB.has(f));
      if (shared) edges.push({ from: a.id, to: b.id });
    }
  }

  const nodeWidth = columnWidth - 24;

  return (
    <div className="overflow-x-auto border rounded-md bg-gray-50/50 p-2">
      <svg width={width} height={height} role="img" aria-label="Architecture map diagram">
        {usedLayers.map((layer, colIndex) => (
          <text
            key={layer}
            x={colIndex * columnWidth + columnWidth / 2 + 10}
            y={16}
            textAnchor="middle"
            className="text-[10px] uppercase fill-gray-400 font-medium"
          >
            {layer}
          </text>
        ))}
        {edges.map((e, i) => {
          const from = positions.get(e.from);
          const to = positions.get(e.to);
          if (!from || !to) return null;
          return (
            <line
              key={i}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke="#94a3b8"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          );
        })}
        {components.map((c) => {
          const pos = positions.get(c.id);
          if (!pos) return null;
          const stroke = LAYER_STROKE[c.layer] ?? LAYER_STROKE.other;
          const label = c.name.length > 22 ? `${c.name.slice(0, 21)}…` : c.name;
          return (
            <g key={c.id}>
              <rect
                x={pos.x - nodeWidth / 2}
                y={pos.y - nodeHeight / 2}
                width={nodeWidth}
                height={nodeHeight}
                rx={6}
                fill="white"
                stroke={stroke}
                strokeWidth={1.5}
              />
              <text x={pos.x} y={pos.y + 4} textAnchor="middle" className="text-[11px] fill-gray-800 font-medium">
                {label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function SymbolBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    function: 'bg-sky-50 text-sky-700',
    class: 'bg-violet-50 text-violet-700',
    component: 'bg-pink-50 text-pink-700',
    api_endpoint: 'bg-green-50 text-green-700',
    db_schema: 'bg-amber-50 text-amber-700',
    module: 'bg-gray-100 text-gray-600',
    queue: 'bg-orange-50 text-orange-700',
    event: 'bg-teal-50 text-teal-700',
    workflow_state_machine: 'bg-indigo-50 text-indigo-700',
    policy_engine: 'bg-rose-50 text-rose-700',
    ai_agent: 'bg-fuchsia-50 text-fuchsia-700',
    tool_call: 'bg-cyan-50 text-cyan-700',
    deployment: 'bg-lime-50 text-lime-700',
    other: 'bg-gray-100 text-gray-500',
  };
  return (
    <span className={`text-xs px-1.5 py-0.5 rounded font-mono font-medium ${colors[type] ?? colors.other}`}>
      {type}
    </span>
  );
}

export function ProjectCodeIntelligenceSection({
  projectId,
  canBackfill = false,
  onBackfill,
  backfillPending = false,
}: {
  projectId: string;
  canBackfill?: boolean;
  onBackfill?: () => void;
  backfillPending?: boolean;
}) {
  const symbols = useGetProjectCodeSymbols<CodeSymbol[]>(projectId, {
    query: { enabled: Boolean(projectId), queryKey: ['code-symbols', projectId] },
  });
  const archMap = useGetProjectArchitectureMap<ArchitectureComponent[]>(projectId, {
    query: { enabled: Boolean(projectId), queryKey: ['arch-map', projectId] },
  });

  const hasSymbols = (symbols.data?.length ?? 0) > 0;
  const hasComponents = (archMap.data?.length ?? 0) > 0;

  if (!hasSymbols && !hasComponents && !symbols.isLoading && !archMap.isLoading) {
    return (
      <Card className={canBackfill ? 'border-amber-200 bg-amber-50/40' : undefined}>
        <CardHeader><CardTitle>Code Intelligence</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-gray-500">
            No code symbols or architecture components extracted yet.
            {canBackfill
              ? ' This project was audited before code-intelligence extraction shipped — run Re-Evaluate to backfill it from retained intelligence, without needing the original archive.'
              : ' This runs automatically during the MECHANISM_EXTRACTION phase of a project audit when an AI key is available.'}
          </p>
          {canBackfill && (
            <Button size="sm" disabled={backfillPending} onClick={onBackfill}>
              <ScanSearch className="h-3.5 w-3.5 mr-1.5" />
              Backfill via Re-Evaluate
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {hasComponents && (
        <Card>
          <CardHeader>
            <div className="flex items-start justify-between flex-wrap gap-2">
              <div>
                <CardTitle>Architecture map ({archMap.data?.length ?? 0} components)</CardTitle>
                <p className="text-xs text-gray-500 mt-1">
                  Grounded from {symbols.data?.length ?? 0} code symbols extracted in this audit.
                  Each component cites the real symbols it was derived from.
                </p>
              </div>
              <div className="flex gap-1.5 flex-wrap">
                {(['json', 'csv', 'md', 'dot', 'mermaid'] as const).map((format) => (
                  <Button key={format} size="sm" variant="outline" asChild>
                    <a href={architectureExportUrl(projectId, format)} download>
                      <Download className="h-3 w-3 mr-1" />
                      {format === 'dot' ? 'DOT' : format === 'mermaid' ? 'Mermaid' : format.toUpperCase()}
                    </a>
                  </Button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <ArchitectureMapDiagram components={archMap.data ?? []} />
            {(archMap.data ?? []).map((c) => (
              <div key={c.id} className={`rounded-md border p-3 space-y-2 ${LAYER_COLOR[c.layer] ?? LAYER_COLOR.other}`}>
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="outline" className="text-xs capitalize">{c.layer}</Badge>
                  <span className="text-sm font-semibold">{c.name}</span>
                </div>
                <p className="text-sm">{c.description}</p>
                {((c as ArchitectureComponent & { evidenceSymbols?: CodeSymbol[] }).evidenceSymbols?.length ?? 0) > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {(c as ArchitectureComponent & { evidenceSymbols?: CodeSymbol[] }).evidenceSymbols?.map((s) => (
                      <span key={s.id} className="inline-flex items-center gap-1 border rounded px-1.5 py-0.5 bg-white text-xs text-gray-700">
                        <SymbolBadge type={s.symbolType} />
                        <span className="font-mono">{s.name}</span>
                        <span className="text-gray-400 truncate max-w-[140px]">{s.filePath}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {hasSymbols && (
        <Card>
          <CardHeader>
            <CardTitle>Code symbols ({symbols.data?.length ?? 0})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {(symbols.data ?? []).map((s) => (
                <div key={s.id} className="border rounded-md p-2.5 bg-white">
                  <div className="flex items-center gap-1.5 flex-wrap mb-1">
                    <SymbolBadge type={s.symbolType} />
                    <span className="text-sm font-medium text-gray-900">{s.name}</span>
                    <span className="text-xs text-gray-400 font-mono truncate max-w-[200px]">{s.filePath}</span>
                  </div>
                  <p className="text-xs text-gray-600">{s.description}</p>
                  {s.excerpt && (
                    <blockquote className="mt-1 border-l-2 border-gray-200 pl-2 text-xs text-gray-500 italic truncate">
                      {s.excerpt.slice(0, 120)}{s.excerpt.length > 120 ? '…' : ''}
                    </blockquote>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
