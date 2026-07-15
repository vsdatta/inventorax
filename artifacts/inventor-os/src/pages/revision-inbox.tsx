import { useMemo, useState } from 'react';
import {
  useListRevisionInbox,
  useGetRevisionInboxSummary,
  useBulkRejectRevisionInboxItems,
  useBulkAssignRevisionInboxReviewer,
  useBulkMarkRevisionInboxReviewed,
  useCreateExport,
} from '@workspace/api-client-react';
import type {
  RevisionInboxItem,
  ListRevisionInboxParams,
  RevisionInboxItemKind,
  RevisionInboxItemUrgency,
  ContributionRevisionStatus,
} from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { formatDate } from '@/lib/format';
import {
  ContributionRevisionsDialog,
  PublicationRevisionsDialog,
} from '@/components/revisions-dialog';
import { AlertTriangle, Inbox, ShieldAlert, FlaskConical } from 'lucide-react';

const URGENCY_TONE: Record<RevisionInboxItemUrgency, string> = {
  CRITICAL: 'bg-red-100 text-red-800 border-red-200',
  HIGH: 'bg-orange-100 text-orange-800 border-orange-200',
  MEDIUM: 'bg-amber-100 text-amber-800 border-amber-200',
  LOW: 'bg-gray-100 text-gray-600 border-gray-200',
};

const STATUS_OPTIONS: ContributionRevisionStatus[] = [
  'DRAFT',
  'PROPOSED',
  'FOUNDER_REVIEW_REQUIRED',
  'APPROVED',
  'REJECTED',
  'SUPERSEDED',
];
const URGENCY_OPTIONS: RevisionInboxItemUrgency[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

const EXPORT_SCOPES: { value: string; label: string }[] = [
  { value: 'revision_inbox_summary', label: 'Inbox summary' },
  { value: 'pending_contribution_revisions', label: 'Pending contribution revisions' },
  { value: 'pending_publication_revisions', label: 'Pending publication revisions' },
  { value: 'contradiction_review', label: 'Contradiction review' },
  { value: 'weakened_evidence_report', label: 'Weakened evidence report' },
  { value: 'revision_decision_audit', label: 'Revision decision audit' },
];

function toggleInArray<T>(arr: T[], value: T): T[] {
  return arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];
}

function SummaryCard({
  title,
  count,
  icon: Icon,
  severity,
}: {
  title: string;
  count: number;
  icon: React.ElementType;
  severity: 'critical' | 'warning' | 'neutral';
}) {
  const border =
    severity === 'critical'
      ? 'border-red-200 bg-red-50'
      : severity === 'warning'
        ? 'border-amber-200 bg-amber-50'
        : 'border-gray-200 bg-white';
  const countColor =
    severity === 'critical' ? 'text-red-700' : severity === 'warning' ? 'text-amber-700' : 'text-gray-900';
  return (
    <Card className={border}>
      <CardContent className="pt-5 pb-4 flex items-center gap-3">
        <Icon className="h-5 w-5 text-gray-500 shrink-0" />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-700 truncate">{title}</p>
          <p className={`text-2xl font-semibold ${countColor}`}>{count}</p>
        </div>
      </CardContent>
    </Card>
  );
}

/** Reuses the existing per-entity revision dialogs so the inbox never re-implements diff/approve/reject/restore. */
function InboxRowDetailTrigger({ item }: { item: RevisionInboxItem }) {
  const trigger = (
    <Button size="sm" variant="outline">
      Open
    </Button>
  );
  if (item.kind === 'contribution') {
    return <ContributionRevisionsDialog contributionId={item.entityId} trigger={trigger} />;
  }
  return <PublicationRevisionsDialog candidateId={item.entityId} trigger={trigger} />;
}

function BulkRejectDialog({
  selected,
  onDone,
}: {
  selected: RevisionInboxItem[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const bulkReject = useBulkRejectRevisionInboxItems();
  const { toast } = useToast();

  async function run() {
    try {
      const result = await bulkReject.mutateAsync({
        data: {
          items: selected.map((s) => ({ id: s.id, kind: s.kind })),
          reviewNotes: notes || undefined,
        },
      });
      toast({
        title: `${result.succeeded} rejected, ${result.failed} failed`,
        description:
          result.failed > 0
            ? result.outcomes
                .filter((o) => !o.ok)
                .map((o) => o.error)
                .join('; ')
            : undefined,
        variant: result.failed > 0 ? 'destructive' : 'default',
      });
      setOpen(false);
      setNotes('');
      onDone();
    } catch (error) {
      toast({
        title: 'Bulk reject failed',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={selected.length === 0}>
          Reject selected ({selected.length})
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject {selected.length} revision(s)</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-500">
          Each item goes through the exact same reject path as the single-item dialog (contribution reject requires
          FOUNDER; publication reject requires FOUNDER or ACADEMIC_REVIEWER). Mixed batches can partially succeed —
          you&apos;ll see a per-item result.
        </p>
        <Textarea
          placeholder="Optional review notes applied to every rejected item"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <DialogFooter>
          <Button onClick={run} disabled={bulkReject.isPending}>
            {bulkReject.isPending ? 'Rejecting…' : 'Confirm reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkAssignDialog({
  selected,
  onDone,
}: {
  selected: RevisionInboxItem[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [assignee, setAssignee] = useState('');
  const bulkAssign = useBulkAssignRevisionInboxReviewer();
  const { toast } = useToast();

  async function run() {
    if (!assignee.trim()) return;
    try {
      const result = await bulkAssign.mutateAsync({
        data: { items: selected.map((s) => ({ id: s.id, kind: s.kind })), assignee: assignee.trim() },
      });
      toast({ title: `${result.succeeded} assigned, ${result.failed} failed` });
      setOpen(false);
      setAssignee('');
      onDone();
    } catch (error) {
      toast({
        title: 'Bulk assign failed',
        description: error instanceof Error ? error.message : 'ADMIN or FOUNDER role required.',
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={selected.length === 0}>
          Assign reviewer ({selected.length})
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Assign reviewer to {selected.length} item(s)</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-500">
          Sets an advisory assigned-reviewer label — it does not change status or grant approval rights.
        </p>
        <Input placeholder="Reviewer name or email" value={assignee} onChange={(e) => setAssignee(e.target.value)} />
        <DialogFooter>
          <Button onClick={run} disabled={bulkAssign.isPending || !assignee.trim()}>
            {bulkAssign.isPending ? 'Assigning…' : 'Confirm assign'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkMarkReviewedDialog({
  selected,
  onDone,
}: {
  selected: RevisionInboxItem[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const bulkMark = useBulkMarkRevisionInboxReviewed();
  const { toast } = useToast();

  async function run() {
    try {
      const result = await bulkMark.mutateAsync({
        data: { items: selected.map((s) => ({ id: s.id, kind: s.kind })), reviewNotes: notes || undefined },
      });
      toast({ title: `${result.succeeded} marked reviewed, ${result.failed} failed` });
      setOpen(false);
      setNotes('');
      onDone();
    } catch (error) {
      toast({
        title: 'Bulk mark-reviewed failed',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={selected.length === 0}>
          Mark reviewed ({selected.length})
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark {selected.length} item(s) as reviewed</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-gray-500">
          Records that a reviewer looked at these revisions without approving or rejecting them. Status is left
          untouched.
        </p>
        <Textarea placeholder="Optional review notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <DialogFooter>
          <Button onClick={run} disabled={bulkMark.isPending}>
            {bulkMark.isPending ? 'Saving…' : 'Confirm'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExportDialog() {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState(EXPORT_SCOPES[0].value);
  const [exportType, setExportType] = useState<'csv' | 'json' | 'md' | 'docx'>('csv');
  const createExport = useCreateExport();
  const { toast } = useToast();

  async function run() {
    try {
      const result = await createExport.mutateAsync({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        data: { exportType, scope: scope as any },
      });
      if (result.status === 'failed') {
        toast({ title: 'Export failed', description: result.error ?? undefined, variant: 'destructive' });
      } else if (result.note) {
        toast({ title: 'Export ready — but nearly empty', description: result.note, variant: 'destructive' });
      } else {
        toast({ title: 'Export ready — see the Exports page for the download link' });
      }
      setOpen(false);
    } catch (error) {
      toast({ title: 'Export failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          Export…
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export revision inbox data</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap gap-3">
          <div>
            <label className="text-sm font-medium text-gray-700">Report</label>
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger className="mt-1 w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPORT_SCOPES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-sm font-medium text-gray-700">Format</label>
            <Select value={exportType} onValueChange={(v) => setExportType(v as typeof exportType)}>
              <SelectTrigger className="mt-1 w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="csv">CSV</SelectItem>
                <SelectItem value="json">JSON</SelectItem>
                <SelectItem value="md">Markdown</SelectItem>
                <SelectItem value="docx">DOCX</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <p className="text-xs text-gray-500">
          Generated files appear on the Exports page with a download link. This never bulk-approves or bulk-restores
          anything — it only reads the current inbox state.
        </p>
        <DialogFooter>
          <Button onClick={run} disabled={createExport.isPending}>
            {createExport.isPending ? 'Generating…' : 'Generate'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RevisionInboxPage() {
  const [statusFilter, setStatusFilter] = useState<ContributionRevisionStatus[]>([
    'DRAFT',
    'PROPOSED',
    'FOUNDER_REVIEW_REQUIRED',
  ]);
  const [kindFilter, setKindFilter] = useState<RevisionInboxItemKind[]>([]);
  const [urgencyFilter, setUrgencyFilter] = useState<RevisionInboxItemUrgency[]>([]);
  const [contradictionOnly, setContradictionOnly] = useState(false);
  const [weakenedEvidenceOnly, setWeakenedEvidenceOnly] = useState(false);
  const [linkedInventionChangeOnly, setLinkedInventionChangeOnly] = useState(false);
  const [reviewer, setReviewer] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const summary = useGetRevisionInboxSummary();

  const params: ListRevisionInboxParams = {
    ...(statusFilter.length ? { status: statusFilter } : {}),
    ...(kindFilter.length ? { kind: kindFilter } : {}),
    ...(urgencyFilter.length ? { urgency: urgencyFilter } : {}),
    ...(contradictionOnly ? { contradictionOnly: true } : {}),
    ...(weakenedEvidenceOnly ? { weakenedEvidenceOnly: true } : {}),
    ...(linkedInventionChangeOnly ? { linkedInventionChangeOnly: true } : {}),
    ...(reviewer.trim() ? { reviewer: reviewer.trim() } : {}),
  };
  const inbox = useListRevisionInbox(params);

  const items = inbox.data ?? [];
  const selectedItems = useMemo(() => items.filter((i) => selected.has(i.id)), [items, selected]);
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id));

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(items.map((i) => i.id)));
  }
  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function refreshAfterBulk() {
    setSelected(new Set());
    inbox.refetch();
    summary.refetch();
  }

  const s = summary.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Revision Inbox</h1>
        <p className="mt-1 text-sm text-gray-500">
          Every pending contribution and publication revision across the whole workspace, in one place — so you
          don&apos;t need to open each research contribution or publication candidate individually. Nothing here is
          synthesized; it&apos;s the same rows the per-entity Revisions dialogs already show.
        </p>
      </div>

      {s && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <SummaryCard title="Total pending" count={s.totalPending} icon={Inbox} severity={s.totalPending > 0 ? 'warning' : 'neutral'} />
          <SummaryCard title="Contradictions" count={s.contradictions} icon={ShieldAlert} severity={s.contradictions > 0 ? 'critical' : 'neutral'} />
          <SummaryCard title="Weakened evidence" count={s.weakenedEvidence} icon={FlaskConical} severity={s.weakenedEvidence > 0 ? 'critical' : 'neutral'} />
          <SummaryCard title="Overdue (>14d)" count={s.overdue} icon={AlertTriangle} severity={s.overdue > 0 ? 'warning' : 'neutral'} />
          <SummaryCard title="Decided today" count={s.approvedToday + s.rejectedToday} icon={Inbox} severity="neutral" />
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filters</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-4">
          <div>
            <p className="text-xs font-medium text-gray-500 mb-1">Status</p>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_OPTIONS.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter((prev) => toggleInArray(prev, st))}
                  className={`text-xs rounded-full border px-2.5 py-1 ${
                    statusFilter.includes(st) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs font-medium text-gray-500 mb-1">Kind</p>
            <div className="flex gap-1.5">
              {(['contribution', 'publication'] as RevisionInboxItemKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter((prev) => toggleInArray(prev, k))}
                  className={`text-xs rounded-full border px-2.5 py-1 capitalize ${
                    kindFilter.includes(k) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200'
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs font-medium text-gray-500 mb-1">Urgency</p>
            <div className="flex gap-1.5">
              {URGENCY_OPTIONS.map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => setUrgencyFilter((prev) => toggleInArray(prev, u))}
                  className={`text-xs rounded-full border px-2.5 py-1 ${
                    urgencyFilter.includes(u) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-1.5 text-xs text-gray-600">
            <Checkbox checked={contradictionOnly} onCheckedChange={(v) => setContradictionOnly(Boolean(v))} />
            Contradiction only
          </label>
          <label className="flex items-center gap-1.5 text-xs text-gray-600">
            <Checkbox checked={weakenedEvidenceOnly} onCheckedChange={(v) => setWeakenedEvidenceOnly(Boolean(v))} />
            Weakened evidence only
          </label>
          <label className="flex items-center gap-1.5 text-xs text-gray-600">
            <Checkbox checked={linkedInventionChangeOnly} onCheckedChange={(v) => setLinkedInventionChangeOnly(Boolean(v))} />
            Linked invention change only
          </label>
          <div>
            <p className="text-xs font-medium text-gray-500 mb-1">Assigned reviewer</p>
            <Input className="w-48 h-8 text-xs" placeholder="Filter by reviewer" value={reviewer} onChange={(e) => setReviewer(e.target.value)} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <CardTitle className="text-base">
              {items.length} item{items.length !== 1 ? 's' : ''}
            </CardTitle>
            <div className="flex items-center gap-1.5">
              <BulkRejectDialog selected={selectedItems} onDone={refreshAfterBulk} />
              <BulkAssignDialog selected={selectedItems} onDone={refreshAfterBulk} />
              <BulkMarkReviewedDialog selected={selectedItems} onDone={refreshAfterBulk} />
              <ExportDialog />
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0 divide-y divide-gray-100">
          {inbox.isLoading ? (
            <p className="py-10 text-center text-sm text-gray-500">Loading…</p>
          ) : items.length === 0 ? (
            <p className="py-10 text-center text-sm text-gray-400">No revisions match the current filters.</p>
          ) : (
            <>
              <div className="flex items-center gap-2 px-4 py-2">
                <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all" />
                <span className="text-xs text-gray-500">Select all</span>
              </div>
              {items.map((item) => (
                <div key={item.id} className="px-4 py-3 flex items-start gap-3">
                  <Checkbox
                    className="mt-1"
                    checked={selected.has(item.id)}
                    onCheckedChange={() => toggleOne(item.id)}
                    aria-label={`Select ${item.entityTitle}`}
                  />
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-gray-900 truncate">{item.entityTitle}</span>
                      <Badge variant="outline" className="capitalize text-[10px]">
                        {item.kind}
                      </Badge>
                      <Badge variant="outline" className={`text-[10px] border ${URGENCY_TONE[item.urgency]}`}>
                        {item.urgency}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {item.status}
                      </Badge>
                      {item.hasContradiction && (
                        <Badge variant="destructive" className="text-[10px]">
                          Contradiction
                        </Badge>
                      )}
                      {item.hasWeakenedEvidence && (
                        <Badge variant="destructive" className="text-[10px]">
                          Weakened evidence
                        </Badge>
                      )}
                      {item.hasLinkedInventionChange && (
                        <Badge variant="secondary" className="text-[10px]">
                          Linked invention change
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-gray-500">
                      {item.projectTitle ? `${item.projectTitle} · ` : ''}
                      {item.ageDays} day{item.ageDays !== 1 ? 's' : ''} old · Created {formatDate(item.createdAt.toString())}
                      {item.assignedReviewer ? ` · Assigned to ${item.assignedReviewer}` : ''}
                    </p>
                    <p className="text-sm text-gray-700 line-clamp-2">{item.rationale}</p>
                    {item.urgencyReasons.length > 0 && (
                      <p className="text-xs text-gray-400">Why: {item.urgencyReasons.join('; ')}</p>
                    )}
                  </div>
                  <InboxRowDetailTrigger item={item} />
                </div>
              ))}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
