import { useState } from 'react';
import { useParams, Link } from 'wouter';
import { useGetInvention, useUpdateInvention } from '@workspace/api-client-react';
import type { InventionDetail } from '@workspace/api-client-react';
import type { InventionUpdateAiAssistanceUsed, InventionUpdatePatentLabel } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone } from '@/lib/format';
import { ArrowLeft, Lock } from 'lucide-react';

export function InventionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const invention = useGetInvention<InventionDetail>(id ?? '', {
    query: { enabled: Boolean(id), queryKey: ['invention', id] },
  });
  const update = useUpdateInvention();
  const { toast } = useToast();
  const [disclosure, setDisclosure] = useState('');
  const [aiUsed, setAiUsed] = useState<InventionUpdateAiAssistanceUsed>('unknown');
  const [aiNotes, setAiNotes] = useState('');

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
              <SelectItem value="requires_prior_art_review">Requires prior-art review</SelectItem>
              <SelectItem value="requires_patent_counsel">Requires patent counsel</SelectItem>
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
