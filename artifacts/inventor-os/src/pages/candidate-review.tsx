import { useState } from 'react';
import { useListCandidates, useGetCandidate, useReviewCandidate } from '@workspace/api-client-react';
import type { CandidateReviewInputAction } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { statusTone } from '@/lib/format';

const ACTIONS: { value: CandidateReviewInputAction; label: string }[] = [
  { value: 'approve', label: 'Approve → register as invention' },
  { value: 'reject', label: 'Reject' },
  { value: 'duplicate', label: 'Mark as duplicate of existing' },
  { value: 'variation', label: 'Mark as variation of existing' },
  { value: 'improvement', label: 'Mark as improvement of existing' },
  { value: 'merge', label: 'Merge into existing invention' },
  { value: 'request_evidence', label: 'Request more evidence' },
];

function ReviewPanel({ candidateId, onDone }: { candidateId: string; onDone: () => void }) {
  const detail = useGetCandidate(candidateId);
  const review = useReviewCandidate();
  const { toast } = useToast();
  const [action, setAction] = useState<CandidateReviewInputAction>('approve');
  const [notes, setNotes] = useState('');
  const [mergeIntoInventionId, setMergeIntoInventionId] = useState('');

  if (detail.isLoading || !detail.data) return <p className="text-sm text-gray-400 p-4">Loading candidate…</p>;
  const c = detail.data;

  async function submit() {
    try {
      await review.mutateAsync({
        id: candidateId,
        data: {
          action,
          notes: notes || undefined,
          mergeIntoInventionId:
            action === 'duplicate' || action === 'merge' ? mergeIntoInventionId || undefined : undefined,
        },
      });
      toast({ title: 'Decision recorded', description: `Candidate ${action}d.` });
      onDone();
    } catch (error) {
      toast({
        title: 'Review failed',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold text-gray-900">{c.title}</h3>
        <p className="mt-1 text-sm text-gray-700">{c.description}</p>
        {c.rationale && <p className="mt-2 text-sm text-gray-500 italic">Rationale: {c.rationale}</p>}
      </div>

      <div>
        <div className="text-sm font-medium text-gray-700 mb-1.5">Evidence ({c.evidence.length})</div>
        <div className="space-y-2">
          {c.evidence.length === 0 && (
            <p className="text-sm text-amber-700">No evidence linked — this candidate cannot be verified until evidence is attached.</p>
          )}
          {c.evidence.map((e) => (
            <blockquote key={e.id} className="border-l-2 border-gray-300 pl-3 text-sm text-gray-600 italic">
              "{e.excerpt}"
            </blockquote>
          ))}
        </div>
      </div>

      <div className="space-y-3 border-t border-gray-100 pt-4">
        <div>
          <label className="text-sm font-medium text-gray-700">Decision</label>
          <Select value={action} onValueChange={(v) => setAction(v as CandidateReviewInputAction)}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ACTIONS.map((a) => (
                <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {(action === 'duplicate' || action === 'merge') && (
          <div>
            <label className="text-sm font-medium text-gray-700">Existing invention ID</label>
            <input
              className="mt-1 w-full rounded-md border border-gray-200 px-3 py-2 text-sm"
              value={mergeIntoInventionId}
              onChange={(e) => setMergeIntoInventionId(e.target.value)}
              placeholder="inv_..."
            />
          </div>
        )}
        <div>
          <label className="text-sm font-medium text-gray-700">Notes</label>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1" rows={3} />
        </div>
        <Button onClick={submit} disabled={review.isPending} className="w-full">
          Record decision
        </Button>
      </div>
    </div>
  );
}

export function CandidateReviewPage() {
  const candidates = useListCandidates({ status: 'pending' });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Candidate Review Queue</h1>
        <p className="mt-1 text-sm text-gray-500">
          Every AI-proposed candidate requires your explicit decision before it can become a registered invention.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardContent className="p-0 divide-y divide-gray-100">
            {candidates.data?.length ? (
              candidates.data.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setSelectedId(c.id)}
                  className={`w-full text-left px-4 py-3 hover:bg-gray-50 ${selectedId === c.id ? 'bg-gray-50' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-gray-900">{c.title}</span>
                    <Badge variant={statusTone(c.status)}>{c.status}</Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-gray-500 line-clamp-1">{c.description}</p>
                </button>
              ))
            ) : (
              <p className="p-6 text-sm text-gray-400">
                {candidates.isLoading ? 'Loading…' : 'No candidates awaiting review.'}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="pt-6">
            {selectedId ? (
              <ReviewPanel
                candidateId={selectedId}
                onDone={() => {
                  setSelectedId(null);
                  candidates.refetch();
                }}
              />
            ) : (
              <p className="text-sm text-gray-400">Select a candidate to review its evidence.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
