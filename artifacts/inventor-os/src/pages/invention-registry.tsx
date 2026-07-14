import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import {
  useListInventions,
  useComputeStaleReadinessScores,
  useListCommercializationReadiness,
} from '@workspace/api-client-react';
import type { InventionReadinessSummary } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate, statusTone } from '@/lib/format';
import { useToast } from '@/hooks/use-toast';
import { RefreshCw } from 'lucide-react';

export function InventionRegistryPage() {
  const inventions = useListInventions();
  const readiness = useListCommercializationReadiness<InventionReadinessSummary[]>();
  const computeStale = useComputeStaleReadinessScores();
  const { toast } = useToast();
  const [needsRecomputeOnly, setNeedsRecomputeOnly] = useState(false);

  const readinessByInventionId = useMemo(() => {
    const map = new Map<string, InventionReadinessSummary>();
    for (const r of readiness.data ?? []) map.set(r.inventionId, r);
    return map;
  }, [readiness.data]);

  const rows = useMemo(() => {
    const all = inventions.data ?? [];
    const sorted = [...all].sort((a, b) => {
      const aStale = readinessByInventionId.get(a.id)?.stale ?? false;
      const bStale = readinessByInventionId.get(b.id)?.stale ?? false;
      if (aStale === bStale) return 0;
      return aStale ? -1 : 1;
    });
    return needsRecomputeOnly
      ? sorted.filter((inv) => readinessByInventionId.get(inv.id)?.stale ?? false)
      : sorted;
  }, [inventions.data, readinessByInventionId, needsRecomputeOnly]);

  async function recomputeAllStale() {
    try {
      const result = await computeStale.mutateAsync();
      toast({
        title: result.updatedCount > 0 ? 'Readiness scores recomputed' : 'No stale scores found',
        description:
          result.updatedCount > 0
            ? `Updated ${result.updatedCount} of ${result.checkedCount} scored invention(s).`
            : `Checked ${result.checkedCount} scored invention(s) — all were already up to date.`,
      });
      inventions.refetch();
      readiness.refetch();
    } catch (error) {
      toast({
        title: 'Recompute failed',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  const staleCount = (inventions.data ?? []).filter(
    (inv) => readinessByInventionId.get(inv.id)?.stale ?? false,
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Invention Registry</h1>
          <p className="mt-1 text-sm text-gray-500">
            The permanent, evidence-linked record of every verified and in-progress invention.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={recomputeAllStale} disabled={computeStale.isPending}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          Recompute all stale scores
        </Button>
      </div>

      <div className="flex items-center gap-2">
        <Switch id="needs-recompute-only" checked={needsRecomputeOnly} onCheckedChange={setNeedsRecomputeOnly} />
        <label htmlFor="needs-recompute-only" className="text-sm text-gray-600">
          Show only inventions that need a recompute
          {staleCount > 0 && <span className="text-amber-700 font-medium"> ({staleCount})</span>}
        </label>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>AI assistance</TableHead>
                <TableHead>Readiness</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length ? (
                rows.map((inv) => {
                  const r = readinessByInventionId.get(inv.id);
                  return (
                    <TableRow key={inv.id}>
                      <TableCell>
                        <Link href={`/inventions/${inv.id}`} className="font-medium text-gray-900 underline underline-offset-2">
                          {inv.title}
                        </Link>
                      </TableCell>
                      <TableCell><Badge variant={statusTone(inv.status)}>{inv.status}</Badge></TableCell>
                      <TableCell className="text-gray-500 capitalize">{inv.aiAssistanceUsed}</TableCell>
                      <TableCell>
                        {!r || !r.hasScore ? (
                          <Badge variant="outline" className="whitespace-nowrap">Not scored</Badge>
                        ) : r.stale ? (
                          <Badge variant="destructive" className="whitespace-nowrap">Needs recompute</Badge>
                        ) : (
                          <Badge variant="secondary" className="whitespace-nowrap">{r.score}/100 · Up to date</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-gray-500">{formatDate(inv.updatedAt)}</TableCell>
                    </TableRow>
                  );
                })
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-gray-400 py-10">
                    {inventions.isLoading
                      ? 'Loading…'
                      : needsRecomputeOnly
                        ? 'No inventions currently need a recompute.'
                        : 'No inventions registered yet — approve a candidate from the review queue.'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
