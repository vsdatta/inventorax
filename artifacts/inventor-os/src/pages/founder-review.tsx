import { useState } from 'react';
import { useGetFounderReviewQueue, useReviewCandidate } from '@workspace/api-client-react';
import type { InventionCandidate, SourceConflict, Invention, ResearchContribution, ResearchGap, InventionComparison } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Link } from 'wouter';
import { formatDate, statusTone } from '@/lib/format';
import { runBulkReview, summarizeBulkReview, type BulkReviewItemResult } from '@/lib/bulkReview';
import { useToast } from '@/hooks/use-toast';
import { Users, AlertTriangle, ListChecks, Microscope, BookMarked, Share2 } from 'lucide-react';

function QueueSummaryCard({
  title,
  count,
  icon: Icon,
  href,
  severity,
}: {
  title: string;
  count: number;
  icon: React.ElementType;
  href: string;
  severity: 'critical' | 'warning' | 'neutral';
}) {
  const border = severity === 'critical'
    ? 'border-red-200 bg-red-50'
    : severity === 'warning'
    ? 'border-amber-200 bg-amber-50'
    : 'border-gray-200 bg-white';
  const countColor = severity === 'critical'
    ? 'text-red-700'
    : severity === 'warning'
    ? 'text-amber-700'
    : 'text-gray-900';

  return (
    <Link href={href}>
      <Card className={`cursor-pointer hover:shadow-md transition-shadow ${border}`}>
        <CardContent className="pt-5 pb-4 flex items-center gap-3">
          <Icon className="h-5 w-5 text-gray-500 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-gray-700 truncate">{title}</p>
            <p className={`text-2xl font-semibold ${countColor}`}>{count}</p>
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

/**
 * Bulk approve/reject for the visible page of candidates. Each selected
 * candidate goes through the same founder-gated POST /candidates/:id/review
 * endpoint used by the single-candidate review flow (via useReviewCandidate)
 * — this only loops that one mutation, never a second write path. Partial
 * failures are reported per-item after the batch finishes, never swallowed.
 */
function CandidateList({ candidates, label, onChanged }: { candidates: InventionCandidate[]; label: string; onChanged: () => void }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [isRunning, setIsRunning] = useState(false);
  const [lastResult, setLastResult] = useState<{ succeeded: number; failed: number; failedTitles: string[] } | null>(null);
  const review = useReviewCandidate();
  const { toast } = useToast();

  if (!candidates.length) return null;
  const visible = candidates.slice(0, 10);
  const visibleIds = visible.map((c) => c.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelected((prev) => {
      if (allVisibleSelected) return new Set();
      return new Set(visibleIds);
    });
  }

  async function runBulkAction(action: 'approve' | 'reject') {
    const ids = [...selected];
    if (ids.length === 0) return;
    setIsRunning(true);
    setLastResult(null);
    try {
      const results = await runBulkReview(ids, (id) => review.mutateAsync({ id, data: { action } }));
      const summary = summarizeBulkReview(results);
      const titleById = new Map(candidates.map((c) => [c.id, c.title]));
      const failedTitles = summary.failedIds.map((id) => titleById.get(id) ?? id);
      setLastResult({ succeeded: summary.succeeded, failed: summary.failed, failedTitles });
      logBulkOutcome(results, action);

      if (summary.failed === 0) {
        toast({ title: `${summary.succeeded} candidate${summary.succeeded !== 1 ? 's' : ''} ${action}d` });
      } else {
        toast({
          title: `${summary.succeeded} succeeded, ${summary.failed} failed`,
          description: `Failed: ${failedTitles.join(', ')}`,
          variant: 'destructive',
        });
      }
      setSelected(new Set());
      onChanged();
    } finally {
      setIsRunning(false);
    }
  }

  function logBulkOutcome(results: BulkReviewItemResult[], action: string) {
    const failures = results.filter((r) => r.status === 'error');
    if (failures.length > 0) {
      // eslint-disable-next-line no-console
      console.warn(`Bulk ${action} had ${failures.length} failure(s):`, failures);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <CardTitle className="text-base">{label}</CardTitle>
          {selected.size > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-gray-500">{selected.size} selected</span>
              <Button size="sm" variant="outline" disabled={isRunning} onClick={() => runBulkAction('approve')}>
                {isRunning ? 'Working…' : 'Approve selected'}
              </Button>
              <Button size="sm" variant="outline" disabled={isRunning} onClick={() => runBulkAction('reject')}>
                {isRunning ? 'Working…' : 'Reject selected'}
              </Button>
            </div>
          )}
        </div>
        {lastResult && (
          <p className={`text-xs mt-1 ${lastResult.failed > 0 ? 'text-red-600' : 'text-green-600'}`}>
            {lastResult.succeeded} succeeded
            {lastResult.failed > 0 && `, ${lastResult.failed} failed (${lastResult.failedTitles.join(', ')})`}
          </p>
        )}
      </CardHeader>
      <CardContent className="divide-y divide-gray-100">
        {visible.length > 1 && (
          <div className="py-1.5 flex items-center gap-2">
            <Checkbox checked={allVisibleSelected} onCheckedChange={toggleAllVisible} aria-label="Select all visible candidates" />
            <span className="text-xs text-gray-500">Select all visible</span>
          </div>
        )}
        {visible.map((c) => (
          <div key={c.id} className="py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Checkbox
                checked={selected.has(c.id)}
                onCheckedChange={() => toggle(c.id)}
                aria-label={`Select ${c.title}`}
              />
              <span className="text-sm text-gray-800 truncate">{c.title}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Badge variant={statusTone(c.status)}>{c.status}</Badge>
              <Link href="/candidates" className="text-xs text-gray-500 underline underline-offset-2">Review</Link>
            </div>
          </div>
        ))}
        {candidates.length > 10 && (
          <p className="py-2 text-xs text-gray-400">…and {candidates.length - 10} more in the Review Queue.</p>
        )}
      </CardContent>
    </Card>
  );
}

function ConflictList({ conflicts }: { conflicts: SourceConflict[] }) {
  if (!conflicts.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Open conflicts (top {Math.min(conflicts.length, 10)})</CardTitle></CardHeader>
      <CardContent className="divide-y divide-gray-100">
        {conflicts.slice(0, 10).map((c) => (
          <div key={c.id} className="py-2 flex items-start gap-2">
            <Badge variant="outline" className="shrink-0 mt-0.5">{c.severity}</Badge>
            <span className="text-sm text-gray-700">{c.description}</span>
          </div>
        ))}
        {conflicts.length > 10 && (
          <p className="py-2 text-xs text-gray-400">…and {conflicts.length - 10} more — go to Research Intelligence → Conflicts to resolve.</p>
        )}
      </CardContent>
    </Card>
  );
}

function InventionReviewList({ inventions }: { inventions: Invention[] }) {
  if (!inventions.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Inventions requiring human review (top {Math.min(inventions.length, 10)})</CardTitle></CardHeader>
      <CardContent className="divide-y divide-gray-100">
        {inventions.slice(0, 10).map((inv) => (
          <div key={inv.id} className="py-2 flex items-center justify-between gap-2">
            <span className="text-sm text-gray-800 truncate">{inv.title}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <Badge variant={statusTone(inv.status)}>{inv.status}</Badge>
              <Link href={`/inventions/${inv.id}`} className="text-xs text-gray-500 underline underline-offset-2">Open</Link>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function ContributionList({ contributions }: { contributions: ResearchContribution[] }) {
  if (!contributions.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Pending research contributions (top {Math.min(contributions.length, 10)})</CardTitle></CardHeader>
      <CardContent className="divide-y divide-gray-100">
        {contributions.slice(0, 10).map((c) => (
          <div key={c.id} className="py-2 flex items-center justify-between gap-2">
            <span className="text-sm text-gray-800 truncate">{c.title}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <Badge variant={statusTone(c.reviewStatus)}>{c.reviewStatus}</Badge>
              <Link href="/research-intelligence" className="text-xs text-gray-500 underline underline-offset-2">Review</Link>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function GapList({ gaps }: { gaps: ResearchGap[] }) {
  if (!gaps.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Open research gaps (top {Math.min(gaps.length, 10)})</CardTitle></CardHeader>
      <CardContent className="divide-y divide-gray-100">
        {gaps.slice(0, 10).map((g) => (
          <div key={g.id} className="py-2 flex items-start gap-2">
            <Badge variant="outline" className="shrink-0 mt-0.5">{g.severity}</Badge>
            <span className="text-sm text-gray-700">{g.explanation}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function SuggestedMergeList({ merges }: { merges: (InventionComparison & { crossFamily?: boolean })[] }) {
  if (!merges.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Suggested family assignments ({merges.length})</CardTitle>
        <p className="text-xs text-gray-500">
          These comparison-backed signals suggest two inventions may belong in the same family.
          Assign via Invention Registry → Open invention → Patent support label / family field, or the Family Explorer.
        </p>
      </CardHeader>
      <CardContent className="divide-y divide-gray-100">
        {merges.slice(0, 10).map((m) => (
          <div key={m.id} className="py-2 space-y-1">
            <div className="flex items-center gap-1.5 text-xs text-gray-500">
              <span className="font-mono">{m.inventionAId.slice(0, 8)}…</span>
              <span>↔</span>
              <span className="font-mono">{m.inventionBId.slice(0, 8)}…</span>
              <Badge variant="outline">{m.classification}</Badge>
            </div>
            {m.recommendedAction && (
              <p className="text-xs text-gray-600">{m.recommendedAction}</p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function FounderReviewPage() {
  const queue = useGetFounderReviewQueue();

  if (queue.isLoading) return <p className="text-gray-500">Loading queue…</p>;
  if (!queue.data) return <p className="text-gray-500">Unable to load review queue.</p>;

  const q = queue.data;
  const totalOpen =
    q.pendingCandidatesTotal +
    q.needsEvidenceCandidatesTotal +
    q.openConflictsTotal +
    q.requiresHumanReviewInventionsTotal +
    q.pendingContributionsTotal +
    q.pendingGapsTotal +
    q.suggestedMergesTotal;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Founder Review Command Center</h1>
        <p className="mt-1 text-sm text-gray-500">
          Everything currently waiting on a founder decision — candidates, conflicts, inventions requiring review,
          research contributions, gaps, and suggested family assignments — pulled live from the same tables the
          individual pages use. Nothing is synthesized.
        </p>
        {totalOpen > 0 && (
          <p className="mt-2 text-sm font-medium text-amber-700">
            <AlertTriangle className="inline h-4 w-4 mr-1 -mt-0.5" />
            {totalOpen} item{totalOpen !== 1 ? 's' : ''} across all categories need founder attention.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
        <QueueSummaryCard title="Pending candidates" count={q.pendingCandidatesTotal} icon={ListChecks} href="/candidates" severity={q.pendingCandidatesTotal > 0 ? 'warning' : 'neutral'} />
        <QueueSummaryCard title="Needs evidence" count={q.needsEvidenceCandidatesTotal} icon={ListChecks} href="/candidates" severity={q.needsEvidenceCandidatesTotal > 0 ? 'warning' : 'neutral'} />
        <QueueSummaryCard title="Open conflicts" count={q.openConflictsTotal} icon={AlertTriangle} href="/research-intelligence" severity={q.openConflictsTotal > 0 ? 'critical' : 'neutral'} />
        <QueueSummaryCard title="Requires human review" count={q.requiresHumanReviewInventionsTotal} icon={BookMarked} href="/inventions" severity={q.requiresHumanReviewInventionsTotal > 0 ? 'critical' : 'neutral'} />
        <QueueSummaryCard title="Pending contributions" count={q.pendingContributionsTotal} icon={Microscope} href="/research-intelligence" severity={q.pendingContributionsTotal > 0 ? 'warning' : 'neutral'} />
        <QueueSummaryCard title="Open research gaps" count={q.pendingGapsTotal} icon={Microscope} href="/research-intelligence" severity={q.pendingGapsTotal > 0 ? 'warning' : 'neutral'} />
        <QueueSummaryCard title="Suggested merges" count={q.suggestedMergesTotal} icon={Share2} href="/invention-families" severity={q.suggestedMergesTotal > 0 ? 'warning' : 'neutral'} />
        <QueueSummaryCard title="Total open" count={totalOpen} icon={Users} href="#" severity={totalOpen > 0 ? 'critical' : 'neutral'} />
      </div>

      <div className="text-xs text-gray-400">Last updated: {formatDate(new Date().toISOString())}</div>

      <div className="space-y-4">
        <CandidateList candidates={(q.pendingCandidates ?? []) as InventionCandidate[]} label={`Pending candidates (${q.pendingCandidatesTotal})`} onChanged={() => queue.refetch()} />
        <CandidateList candidates={(q.needsEvidenceCandidates ?? []) as InventionCandidate[]} label={`Needs evidence (${q.needsEvidenceCandidatesTotal})`} onChanged={() => queue.refetch()} />
        <InventionReviewList inventions={(q.requiresHumanReviewInventions ?? []) as Invention[]} />
        <ConflictList conflicts={(q.openConflicts ?? []) as SourceConflict[]} />
        <ContributionList contributions={(q.pendingContributions ?? []) as ResearchContribution[]} />
        <GapList gaps={(q.pendingGaps ?? []) as ResearchGap[]} />
        <SuggestedMergeList merges={(q.suggestedMerges ?? []) as InventionComparison[]} />
      </div>
    </div>
  );
}
