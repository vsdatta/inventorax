import { useGetProjectCodeSymbols, useGetProjectArchitectureMap } from '@workspace/api-client-react';
import type { CodeSymbol, ArchitectureComponent } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScanSearch } from 'lucide-react';

const LAYER_COLOR: Record<string, string> = {
  frontend: 'bg-blue-50 text-blue-700 border-blue-200',
  backend: 'bg-green-50 text-green-700 border-green-200',
  database: 'bg-amber-50 text-amber-700 border-amber-200',
  integration: 'bg-purple-50 text-purple-700 border-purple-200',
  infra: 'bg-gray-50 text-gray-700 border-gray-200',
  other: 'bg-gray-50 text-gray-600 border-gray-200',
};

function SymbolBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    function: 'bg-sky-50 text-sky-700',
    class: 'bg-violet-50 text-violet-700',
    component: 'bg-pink-50 text-pink-700',
    api_endpoint: 'bg-green-50 text-green-700',
    db_schema: 'bg-amber-50 text-amber-700',
    module: 'bg-gray-100 text-gray-600',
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
            <CardTitle>Architecture map ({archMap.data?.length ?? 0} components)</CardTitle>
            <p className="text-xs text-gray-500">
              Grounded from {symbols.data?.length ?? 0} code symbols extracted in this audit.
              Each component cites the real symbols it was derived from.
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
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
