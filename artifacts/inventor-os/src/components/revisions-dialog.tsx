import { useState } from 'react';
import type { ContributionRevision, PublicationRevision } from '@workspace/api-client-react';
import {
  useListContributionRevisions,
  useApproveContributionRevision,
  useRejectContributionRevision,
  useRestoreContributionRevision,
  useListPublicationRevisions,
  useApprovePublicationRevision,
  useRejectPublicationRevision,
  useRestorePublicationRevision,
} from '@workspace/api-client-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone } from '@/lib/format';
import { History } from 'lucide-react';

type AnyRevision = ContributionRevision | PublicationRevision;

/**
 * A field-level before/after view for one revision. Reads directly from the
 * revision's own recorded previousVersion/proposedVersion snapshots — never
 * re-derives what "changed" from the live row, so it stays accurate even
 * after the live row has since moved on (approved, then superseded again).
 */
function RevisionDiff({ revision }: { revision: AnyRevision }) {
  const previous = revision.previousVersion as Record<string, unknown>;
  const proposed = revision.proposedVersion as Record<string, unknown>;
  return (
    <div className="space-y-1.5">
      {revision.changedFields.map((field) => (
        <div key={field} className="grid grid-cols-[7rem_1fr_1fr] gap-2 text-xs items-start">
          <span className="font-medium text-gray-600">{field}</span>
          <span className="text-red-600 line-through break-words">{formatValue(previous[field])}</span>
          <span className="text-green-700 break-words">{formatValue(proposed[field])}</span>
        </div>
      ))}
    </div>
  );
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  return JSON.stringify(value);
}

function ReviewActions({
  revision,
  onApprove,
  onReject,
  onRestore,
  isPending,
}: {
  revision: AnyRevision;
  onApprove: () => void;
  onReject: () => void;
  onRestore: () => void;
  isPending: boolean;
}) {
  if (revision.status === 'PROPOSED' || revision.status === 'FOUNDER_REVIEW_REQUIRED') {
    return (
      <div className="flex gap-1.5">
        <Button size="sm" onClick={onApprove} disabled={isPending}>Approve</Button>
        <Button size="sm" variant="outline" onClick={onReject} disabled={isPending}>Reject</Button>
      </div>
    );
  }
  if (revision.status === 'APPROVED') {
    return (
      <Button size="sm" variant="outline" onClick={onRestore} disabled={isPending}>
        Restore previous version
      </Button>
    );
  }
  return null;
}

function RevisionCard({ revision, children }: { revision: AnyRevision; children: React.ReactNode }) {
  return (
    <div className="border border-gray-200 rounded-md p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Badge variant={statusTone(revision.status)}>{revision.status}</Badge>
        <span className="text-xs text-gray-400">{formatDate(revision.createdAt)}</span>
      </div>
      <p className="text-sm text-gray-700">{revision.rationale}</p>
      {revision.aiAssistanceDisclosure && (
        <p className="text-xs text-gray-400 italic">AI disclosure: {revision.aiAssistanceDisclosure}</p>
      )}
      {revision.changedFields.length > 0 ? (
        <RevisionDiff revision={revision} />
      ) : (
        <p className="text-xs text-gray-400">No fields changed on this proposal.</p>
      )}
      {revision.reviewNotes && (
        <p className="text-xs text-gray-500">Review notes: {revision.reviewNotes}</p>
      )}
      {children}
    </div>
  );
}

/** Founder-facing review surface for research contribution revisions: compare, approve, reject, or restore. */
export function ContributionRevisionsDialog({ contributionId, trigger }: { contributionId: string; trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const revisions = useListContributionRevisions<ContributionRevision[]>(contributionId, {
    query: { enabled: open, queryKey: ['contribution-revisions', contributionId] },
  });
  const approve = useApproveContributionRevision();
  const reject = useRejectContributionRevision();
  const restore = useRestoreContributionRevision();
  const { toast } = useToast();

  async function run(action: 'approve' | 'reject' | 'restore', id: string) {
    const mutation = action === 'approve' ? approve : action === 'reject' ? reject : restore;
    try {
      await mutation.mutateAsync({ id });
      revisions.refetch();
    } catch (error) {
      toast({
        title: `Could not ${action} revision`,
        description: error instanceof Error ? error.message : 'Only a FOUNDER may take this action.',
        variant: 'destructive',
      });
    }
  }

  const sorted = [...(revisions.data ?? [])].sort((a, b) => b.createdAt.toString().localeCompare(a.createdAt.toString()));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Contribution revision history</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-y-auto">
          {revisions.isLoading ? (
            <p className="text-sm text-gray-500">Loading…</p>
          ) : sorted.length === 0 ? (
            <p className="text-sm text-gray-400">No revisions proposed yet for this contribution.</p>
          ) : (
            sorted.map((r) => (
              <RevisionCard key={r.id} revision={r}>
                <ReviewActions
                  revision={r}
                  isPending={approve.isPending || reject.isPending || restore.isPending}
                  onApprove={() => run('approve', r.id)}
                  onReject={() => run('reject', r.id)}
                  onRestore={() => run('restore', r.id)}
                />
              </RevisionCard>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Founder/academic-reviewer-facing review surface for publication redraft revisions. */
export function PublicationRevisionsDialog({ candidateId, trigger }: { candidateId: string; trigger: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const revisions = useListPublicationRevisions<PublicationRevision[]>(candidateId, {
    query: { enabled: open, queryKey: ['publication-revisions', candidateId] },
  });
  const approve = useApprovePublicationRevision();
  const reject = useRejectPublicationRevision();
  const restore = useRestorePublicationRevision();
  const { toast } = useToast();

  async function run(action: 'approve' | 'reject' | 'restore', id: string) {
    const mutation = action === 'approve' ? approve : action === 'reject' ? reject : restore;
    try {
      await mutation.mutateAsync({ id });
      revisions.refetch();
    } catch (error) {
      toast({
        title: `Could not ${action} revision`,
        description: error instanceof Error ? error.message : 'You do not have permission to take this action.',
        variant: 'destructive',
      });
    }
  }

  const sorted = [...(revisions.data ?? [])].sort((a, b) => b.createdAt.toString().localeCompare(a.createdAt.toString()));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Publication redraft history</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 max-h-[60vh] overflow-y-auto">
          {revisions.isLoading ? (
            <p className="text-sm text-gray-500">Loading…</p>
          ) : sorted.length === 0 ? (
            <p className="text-sm text-gray-400">No redrafts proposed yet for this candidate.</p>
          ) : (
            sorted.map((r) => (
              <RevisionCard key={r.id} revision={r}>
                <ReviewActions
                  revision={r}
                  isPending={approve.isPending || reject.isPending || restore.isPending}
                  onApprove={() => run('approve', r.id)}
                  onReject={() => run('reject', r.id)}
                  onRestore={() => run('restore', r.id)}
                />
              </RevisionCard>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Small trigger button showing a count badge — used inline in list rows. */
export function RevisionsTriggerButton({ count }: { count?: number }) {
  return (
    <Button size="sm" variant="outline">
      <History className="h-3.5 w-3.5 mr-1.5" />
      Revisions{count ? ` (${count})` : ''}
    </Button>
  );
}
