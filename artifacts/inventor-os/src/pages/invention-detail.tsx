import { useState } from 'react';
import { useParams, Link } from 'wouter';
import {
  useGetInvention,
  useUpdateInvention,
  useGetInventionReadiness,
  useComputeInventionReadiness,
  useListCommercializationPaths,
  useCreateCommercializationPath,
} from '@workspace/api-client-react';
import type { InventionDetail, CommercializationReadiness } from '@workspace/api-client-react';
import type { InventionUpdateAiAssistanceUsed, InventionUpdatePatentLabel } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone } from '@/lib/format';
import { ArrowLeft, Lock, RefreshCw, TrendingUp } from 'lucide-react';

export function InventionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const invention = useGetInvention<InventionDetail>(id ?? '', {
    query: { enabled: Boolean(id), queryKey: ['invention', id] },
  });
  const update = useUpdateInvention();
  const readiness = useGetInventionReadiness<CommercializationReadiness>(id ?? '', {
    query: { enabled: Boolean(id), queryKey: ['readiness', id], retry: false },
  });
  const computeReadiness = useComputeInventionReadiness();
  const paths = useListCommercializationPaths({ inventionId: id ?? '' }, {
    query: { enabled: Boolean(id), queryKey: ['cpaths', id] },
  });
  const createPath = useCreateCommercializationPath();
  const { toast } = useToast();
  const [disclosure, setDisclosure] = useState('');
  const [aiUsed, setAiUsed] = useState<InventionUpdateAiAssistanceUsed>('unknown');
  const [aiNotes, setAiNotes] = useState('');
  const [newPathType, setNewPathType] = useState('licensing');
  const [newPathDesc, setNewPathDesc] = useState('');

  if (invention.isLoading) return <p className="text-gray-500">Loading…</p>;
  if (!invention.data) return <p className="text-gray-500">Invention not found.</p>;
  const inv = invention.data;
  const locked = !!inv.lockedAt;

  async function saveDisclosure() {
    try {
      await update.mutateAsync({
        id: id!,
        data: {
          inventorshipDisclosure: disclosure || inv.inventorshipDisclosure || undefined,
          aiAssistanceUsed: aiUsed,
          aiAssistanceNotes: aiNotes || undefined,
        },
      });
      toast({ title: 'Disclosure saved' });
      invention.refetch();
    } catch (error) {
      toast({ title: 'Save failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  async function setPatentLabel(value: InventionUpdatePatentLabel) {
    try {
      await update.mutateAsync({ id: id!, data: { patentLabel: value } });
      toast({ title: 'Patent label updated' });
      invention.refetch();
    } catch (error) {
      toast({ title: 'Update failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  async function recomputeReadiness() {
    try {
      await computeReadiness.mutateAsync({ id: id! });
      toast({ title: 'Readiness score updated' });
      readiness.refetch();
    } catch (error) {
      toast({ title: 'Compute failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  async function addPath() {
    if (!newPathDesc.trim()) return;
    try {
      await createPath.mutateAsync({
        data: {
          inventionId: id!,
          pathType: newPathType as 'licensing' | 'product' | 'internal_tool' | 'spinoff',
          description: newPathDesc.trim(),
        },
      });
      toast({ title: 'Path added' });
      setNewPathDesc('');
      paths.refetch();
    } catch (error) {
      toast({ title: 'Failed to add path', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  async function lockInvention() {
    try {
      await update.mutateAsync({ id: id!, data: { locked: true } });
      toast({ title: 'Invention locked' });
      invention.refetch();
    } catch (error) {
      toast({ title: 'Lock failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-6">
      <Link href="/inventions" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900">
        <ArrowLeft className="h-4 w-4" /> Back to invention registry
      </Link>

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{inv.title}</h1>
          <p className="mt-1 text-sm text-gray-500">Last updated {formatDate(inv.updatedAt)}</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={statusTone(inv.status)}>{inv.status}</Badge>
          {locked && <Badge variant="outline"><Lock className="h-3 w-3 mr-1" />Locked</Badge>}
        </div>
      </div>

      <Card>
        <CardHeader><CardTitle>Description</CardTitle></CardHeader>
        <CardContent><p className="text-sm text-gray-700 whitespace-pre-wrap">{inv.description}</p></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Patent support label</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <p className="text-sm text-gray-500">
            This label supports patent preparation only — it is never a patentability
            determination, and never overrides patent counsel.
          </p>
          <Select
            value={inv.patentLabel}
            onValueChange={(v) => setPatentLabel(v as InventionUpdatePatentLabel)}
            disabled={locked || update.isPending}
          >
            <SelectTrigger className="w-64"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None</SelectItem>
              <SelectItem value="invention_candidate">Invention candidate</SelectItem>
              <SelectItem value="possible_improvement">Possible improvement</SelectItem>
              <SelectItem value="possible_variation">Possible variation</SelectItem>
              <SelectItem value="possible_subcomponent">Possible subcomponent</SelectItem>
              <SelectItem value="possible_parent_child_relationship">Possible parent/child relationship</SelectItem>
              <SelectItem value="requires_prior_art_review">Requires prior-art review</SelectItem>
              <SelectItem value="requires_patent_counsel">Requires patent counsel</SelectItem>
              <SelectItem value="insufficient_evidence">Insufficient evidence</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Evidence trail ({inv.evidence.length})</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {inv.evidence.length === 0 ? (
            <p className="text-sm text-amber-700">No evidence linked yet.</p>
          ) : (
            inv.evidence.map((e) => (
              <blockquote key={e.id} className="border-l-2 border-gray-300 pl-3 text-sm text-gray-600 italic">
                "{e.excerpt}"
              </blockquote>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4" /> Commercialization readiness
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {readiness.data ? (
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <div className="text-3xl font-bold text-gray-900">{readiness.data.score}<span className="text-base font-normal text-gray-400">/100</span></div>
                <div className="flex-1 bg-gray-100 rounded-full h-2.5">
                  <div
                    className="h-2.5 rounded-full bg-emerald-500"
                    style={{ width: `${readiness.data.score}%` }}
                  />
                </div>
                {readiness.data.stale && (
                  <Badge variant="destructive" className="whitespace-nowrap">
                    Recompute recommended
                  </Badge>
                )}
              </div>
              {readiness.data.stale && (
                <p className="text-xs text-amber-700">
                  This invention changed after the score was last computed — the numbers below may no longer reflect current evidence, status, or patent label.
                </p>
              )}
              <p className="text-sm text-gray-600">{readiness.data.rationale}</p>
              <div className="space-y-1">
                {((readiness.data.factors as { label: string; met: boolean; weight: number; detail: string }[]) ?? []).map((f, i) => (
                  <div key={i} className="flex items-start gap-2 text-xs">
                    <span className={f.met ? 'text-emerald-600' : 'text-gray-400'}>
                      {f.met ? '✓' : '○'}
                    </span>
                    <span className={f.met ? 'text-gray-700' : 'text-gray-400'}>
                      <span className="font-medium">{f.label}</span> (+{f.weight}) — {f.detail}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-gray-400">Computed {formatDate(readiness.data.computedAt)}</p>
            </div>
          ) : (
            <p className="text-sm text-amber-700">No readiness score computed yet. Rule-based scoring uses evidence, disclosure, validation, and review status — no AI key required.</p>
          )}
          <Button size="sm" variant="outline" onClick={recomputeReadiness} disabled={computeReadiness.isPending}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            {readiness.data ? 'Recompute score' : 'Compute score'}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Commercialization paths</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {(paths.data?.length ?? 0) === 0 ? (
            <p className="text-sm text-gray-400">No commercialization paths recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {paths.data?.map((p) => (
                <div key={p.id} className="flex items-start gap-2 border-b border-gray-100 pb-2 last:border-0">
                  <Badge variant="outline">{p.pathType}</Badge>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-gray-700">{p.description}</p>
                  </div>
                  <Badge variant={statusTone(p.status)}>{p.status}</Badge>
                </div>
              ))}
            </div>
          )}
          {!locked && (
            <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-gray-100">
              <Select value={newPathType} onValueChange={setNewPathType}>
                <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="licensing">Licensing</SelectItem>
                  <SelectItem value="product">Product</SelectItem>
                  <SelectItem value="internal_tool">Internal tool</SelectItem>
                  <SelectItem value="spinoff">Spinoff</SelectItem>
                </SelectContent>
              </Select>
              <input
                className="flex-1 min-w-[180px] border border-gray-200 rounded-md px-3 py-2 text-sm"
                placeholder="Brief path description…"
                value={newPathDesc}
                onChange={(e) => setNewPathDesc(e.target.value)}
              />
              <Button size="sm" onClick={addPath} disabled={createPath.isPending || !newPathDesc.trim()}>Add path</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Inventorship &amp; AI-assistance disclosure</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-gray-500">
            Required founder disclosure of how this invention was conceived, for accurate inventorship records.
          </p>
          <Textarea
            placeholder={inv.inventorshipDisclosure || 'Describe the conception and development of this invention…'}
            value={disclosure}
            onChange={(e) => setDisclosure(e.target.value)}
            rows={4}
            disabled={locked}
          />
          <div>
            <label className="text-sm font-medium text-gray-700">Was AI assistance used?</label>
            <Select value={aiUsed} onValueChange={(v) => setAiUsed(v as InventionUpdateAiAssistanceUsed)}>
              <SelectTrigger className="mt-1 w-48" disabled={locked}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="yes">Yes</SelectItem>
                <SelectItem value="no">No</SelectItem>
                <SelectItem value="unknown">Unknown</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Textarea
            placeholder="Notes on AI assistance (optional)"
            value={aiNotes}
            onChange={(e) => setAiNotes(e.target.value)}
            rows={2}
            disabled={locked}
          />
          <div className="flex gap-2">
            <Button onClick={saveDisclosure} disabled={locked || update.isPending}>Save disclosure</Button>
            {!locked && (
              <Button variant="outline" onClick={lockInvention} disabled={update.isPending}>
                <Lock className="h-4 w-4 mr-2" /> Lock this record
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
