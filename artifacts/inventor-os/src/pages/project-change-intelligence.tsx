import {
  useGetProjectChangeIntelligence,
  useProcessProjectInvalidations,
} from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { RefreshCcw, Clock, CheckCircle2, XCircle, FileEdit, ShieldAlert, ThumbsUp, ThumbsDown } from 'lucide-react';

const ENTITY_TYPE_LABEL: Record<string, string> = {
  commercialization_readiness: 'Commercialization readiness',
  research_contribution: 'Research contributions',
  publication_candidate: 'Publication candidates',
};

/**
 * Real invalidation-ticket counts for this project: what the last detected
 * change impacted, and whether each affected entity has already been
 * recomputed, is still waiting, or failed. "Process now" resolves exactly
 * the open tickets — it never re-scores the whole registry.
 */
export function ProjectChangeIntelligencePanel({ projectId }: { projectId: string }) {
  const { toast } = useToast();
  const summary = useGetProjectChangeIntelligence(projectId, {
    query: { enabled: Boolean(projectId), queryKey: ['change-intelligence', projectId] },
  });
  const process = useProcessProjectInvalidations();

  async function handleProcess() {
    try {
      const result = await process.mutateAsync({ id: projectId });
      const reviewRequired = (result.contributions.revisionsProposedCount ?? 0) + (result.publications.revisionsProposedCount ?? 0);
      toast({
        title: 'Invalidations processed',
        description: `Readiness: ${result.readiness.recomputedCount} recomputed. Contributions: ${result.contributions.recomputedCount} recomputed. Publications: ${result.publications.recomputedCount} recomputed.${
          reviewRequired > 0 ? ` ${reviewRequired} proposed revision(s) are waiting on founder review.` : ' Everything else was reused, not recomputed.'
        }`,
      });
      summary.refetch();
    } catch (error) {
      toast({
        title: 'Could not process invalidations',
        description: error instanceof Error ? error.message : 'An unexpected error occurred.',
        variant: 'destructive',
      });
    }
  }

  const data = summary.data;
  const entityTypes = Object.keys(data?.byEntityType ?? {});
  const hasAnyTickets = (data?.waiting ?? 0) + (data?.recomputed ?? 0) + (data?.failed ?? 0) > 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle>Change intelligence</CardTitle>
        <Button
          size="sm"
          variant="outline"
          onClick={handleProcess}
          disabled={process.isPending || !data?.waiting}
        >
          <RefreshCcw className={`h-3.5 w-3.5 mr-1.5 ${process.isPending ? 'animate-spin' : ''}`} />
          Process now{data?.waiting ? ` (${data.waiting})` : ''}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {summary.isLoading ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : !hasAnyTickets ? (
          <p className="text-sm text-gray-400">
            No downstream entities have been invalidated by a source change yet.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-4 text-sm">
              <span className="flex items-center gap-1.5 text-amber-700">
                <Clock className="h-3.5 w-3.5" /> {data?.waiting ?? 0} waiting
              </span>
              <span className="flex items-center gap-1.5 text-green-700">
                <CheckCircle2 className="h-3.5 w-3.5" /> {data?.recomputed ?? 0} recomputed
              </span>
              <span className="flex items-center gap-1.5 text-red-700">
                <XCircle className="h-3.5 w-3.5" /> {data?.failed ?? 0} failed
              </span>
            </div>
            <div className="space-y-2">
              {entityTypes.map((entityType) => {
                const counts = data?.byEntityType[entityType];
                if (!counts) return null;
                return (
                  <div key={entityType} className="flex items-center justify-between border-b border-gray-100 py-1.5 last:border-0">
                    <span className="text-sm text-gray-700">{ENTITY_TYPE_LABEL[entityType] ?? entityType}</span>
                    <div className="flex items-center gap-1.5">
                      {counts.waiting > 0 && <Badge variant="outline" className="text-amber-700 border-amber-200">{counts.waiting} waiting</Badge>}
                      {counts.recomputed > 0 && <Badge variant="outline" className="text-green-700 border-green-200">{counts.recomputed} recomputed</Badge>}
                      {counts.failed > 0 && <Badge variant="outline" className="text-red-700 border-red-200">{counts.failed} failed</Badge>}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {(data?.revisionsProposed ?? 0) > 0 && (
          <div className="border-t border-gray-100 pt-3 space-y-2">
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Proposed revisions</p>
            <div className="flex flex-wrap gap-4 text-sm">
              <span className="flex items-center gap-1.5 text-gray-700">
                <FileEdit className="h-3.5 w-3.5" /> {data?.revisionsProposed ?? 0} proposed
              </span>
              {(data?.reviewRequired ?? 0) > 0 && (
                <span className="flex items-center gap-1.5 text-amber-700">
                  <ShieldAlert className="h-3.5 w-3.5" /> {data?.reviewRequired} awaiting founder review
                </span>
              )}
              <span className="flex items-center gap-1.5 text-green-700">
                <ThumbsUp className="h-3.5 w-3.5" /> {data?.approvedRevisions ?? 0} approved
              </span>
              <span className="flex items-center gap-1.5 text-red-700">
                <ThumbsDown className="h-3.5 w-3.5" /> {data?.rejectedRevisions ?? 0} rejected
              </span>
            </div>
            <p className="text-xs text-gray-400">
              Prose, contradiction, and linkage changes never overwrite founder-edited content
              automatically — review them from the Contributions and Publications tables.
            </p>
          </div>
        )}
        {(() => {
          const gaps = (data?.impact as { gaps?: string[] } | null | undefined)?.gaps;
          if (!gaps || gaps.length === 0) return null;
          return (
            <p className="text-xs text-gray-400">Known gaps in this analysis: {gaps.join('; ')}</p>
          );
        })()}
      </CardContent>
    </Card>
  );
}
