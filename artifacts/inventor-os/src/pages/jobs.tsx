import { useState } from 'react';
import { Link } from 'wouter';
import {
  useListJobRuns,
  usePauseJobRun,
  useCancelJobRun,
  useResumeJobRun,
  useRetryJobRun,
  useReauditProject,
  useGetJobRunAuditTrail,
  useGetJobRunCheckpoints,
  useRetryFailedUnits,
  useGetJobRun,
  getGetJobRunDiagnosticUrl,
  type JobRun,
  type JobCheckpoint,
} from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { formatDate, humanizeLifecycleStatus } from '@/lib/format';
import { Pause, Play, RotateCcw, X, History, Loader2, ListChecks, Download, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';

const CHECKPOINT_STATUS_TONE: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  SUCCEEDED: 'default',
  FAILED: 'destructive',
  RUNNING: 'secondary',
  PENDING: 'outline',
  SKIPPED: 'outline',
  INVALIDATED: 'outline',
};

/** Groups checkpoint rows by phase, alphabetically within each group. */
function groupByPhase(rows: JobCheckpoint[]): Map<string, JobCheckpoint[]> {
  const map = new Map<string, JobCheckpoint[]>();
  for (const c of rows) {
    const list = map.get(c.phase) ?? [];
    list.push(c);
    map.set(c.phase, list);
  }
  return map;
}

type CheckpointFilter = 'all' | 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'reused' | 'report';

function CheckpointsDialog({ jobRunId, onClose }: { jobRunId: string; onClose: () => void }) {
  const checkpoints = useGetJobRunCheckpoints(jobRunId, { query: { queryKey: ['job-run-checkpoints', jobRunId] } });
  const [filter, setFilter] = useState<CheckpointFilter>('all');
  const [expandedPhases, setExpandedPhases] = useState<Set<string>>(new Set());

  const allRows: JobCheckpoint[] = checkpoints.data ?? [];

  const filteredRows = allRows.filter((c) => {
    if (filter === 'all') return true;
    if (filter === 'reused') return (c as JobCheckpoint & { carriedForward?: boolean }).carriedForward;
    if (filter === 'report') return c.phase === 'REPORT_GENERATION';
    return c.status === filter;
  });

  const groups = groupByPhase(filteredRows);
  const phases = [...groups.keys()].sort();

  const succeeded = allRows.filter((c) => c.status === 'SUCCEEDED').length;
  const failed = allRows.filter((c) => c.status === 'FAILED').length;
  const reused = allRows.filter((c) => (c as JobCheckpoint & { carriedForward?: boolean }).carriedForward).length;

  const togglePhase = (phase: string) => {
    setExpandedPhases((prev) => {
      const next = new Set(prev);
      if (next.has(phase)) next.delete(phase);
      else next.add(phase);
      return next;
    });
  };

  const FILTERS: { key: CheckpointFilter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'SUCCEEDED', label: 'Succeeded' },
    { key: 'FAILED', label: 'Failed' },
    { key: 'PENDING', label: 'Pending' },
    { key: 'reused', label: 'Reused' },
    { key: 'report', label: 'Reports' },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Checkpoints</DialogTitle>
        </DialogHeader>

        {/* Summary line */}
        {!checkpoints.isLoading && allRows.length > 0 && (
          <p className="text-sm text-gray-500">
            {succeeded} succeeded · {failed} failed · {reused > 0 ? `${reused} reused · ` : ''}{allRows.length - succeeded - failed} pending/other — {allRows.length} total
          </p>
        )}

        {/* Filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium border transition-colors ${
                filter === f.key
                  ? 'bg-gray-900 text-white border-gray-900'
                  : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="space-y-1 max-h-96 overflow-y-auto">
          {checkpoints.isLoading && <p className="text-sm text-gray-500">Loading…</p>}
          {!checkpoints.isLoading && allRows.length === 0 && (
            <p className="text-sm text-gray-500">
              No checkpoint units recorded for this run (it may predate granular checkpointing).
            </p>
          )}
          {!checkpoints.isLoading && filteredRows.length === 0 && allRows.length > 0 && (
            <p className="text-sm text-gray-500">No units match this filter.</p>
          )}

          {phases.map((phase) => {
            const phaseRows = groups.get(phase) ?? [];
            const isExpanded = expandedPhases.has(phase);
            const phaseFailed = phaseRows.filter((r) => r.status === 'FAILED').length;
            const phaseSucceeded = phaseRows.filter((r) => r.status === 'SUCCEEDED').length;
            const phaseReused = phaseRows.filter((r) => (r as JobCheckpoint & { carriedForward?: boolean }).carriedForward).length;

            return (
              <div key={phase} className="rounded border border-gray-100">
                <button
                  type="button"
                  className="w-full flex items-center justify-between px-3 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
                  onClick={() => togglePhase(phase)}
                >
                  <div className="flex items-center gap-2">
                    {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    <span className="font-mono text-xs">{phase}</span>
                    {phaseFailed > 0 && <Badge variant="destructive" className="text-[10px] h-4">{phaseFailed} failed</Badge>}
                    {phaseReused > 0 && <Badge variant="outline" className="text-[10px] h-4">{phaseReused} reused</Badge>}
                  </div>
                  <span className="text-xs text-gray-400">{phaseSucceeded}/{phaseRows.length}</span>
                </button>

                {isExpanded && (
                  <div className="border-t border-gray-100 divide-y divide-gray-50">
                    {phaseRows.map((c) => {
                      const ext = c as JobCheckpoint & { carriedForward?: boolean };
                      return (
                        <div key={c.id} className="px-3 py-2 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono text-gray-700 truncate">
                                {c.unitType} · {c.unitKey}
                              </div>
                              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-gray-400 mt-0.5">
                                {c.attempt > 1 && <span>attempt {c.attempt}</span>}
                                {c.inputHash && <span title="Input hash">in:{c.inputHash.slice(0, 8)}</span>}
                                {c.outputHash && <span title="Output hash">out:{c.outputHash.slice(0, 8)}</span>}
                                {c.outputReference && <span className="truncate max-w-[12rem]" title={c.outputReference}>{c.outputReference}</span>}
                              </div>
                              {c.errorMessage && <div className="text-red-600 mt-0.5 break-words">{c.errorMessage}</div>}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {ext.carriedForward && (
                                <span className="rounded bg-blue-50 text-blue-700 px-1.5 py-0.5 text-[10px] font-medium">reused</span>
                              )}
                              <Badge variant={CHECKPOINT_STATUS_TONE[c.status] ?? 'outline'} className="text-[10px]">
                                {c.status}
                              </Badge>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_TONE: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  QUEUED: 'outline',
  RUNNING: 'secondary',
  PAUSED: 'outline',
  COMPLETED: 'default',
  COMPLETED_WITH_WARNINGS: 'secondary',
  FAILED: 'destructive',
  CANCELLED: 'outline',
};

function AuditTrailDialog({ jobRunId, onClose }: { jobRunId: string; onClose: () => void }) {
  const trail = useGetJobRunAuditTrail(jobRunId, { query: { queryKey: ['job-run-audit-trail', jobRunId] } });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Job audit trail</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {trail.isLoading && <p className="text-sm text-gray-500">Loading…</p>}
          {trail.data?.length === 0 && <p className="text-sm text-gray-500">No events yet.</p>}
          {trail.data?.map((e) => (
            <div key={e.id} className="text-sm border-b border-gray-100 pb-2">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs text-gray-800">{e.action}</span>
                <span className="text-xs text-gray-500">{formatDate(e.createdAt)}</span>
              </div>
              <div className="text-xs text-gray-500">{e.actorUserId ?? 'system'}</div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Segmented progress bar: reused (blue) / newly done (green) / failed (red) / remaining (gray). */
function SegmentedProgressBar({ job }: { job: JobRun }) {
  const cs = (job as JobRun & { checkpointSummary?: Record<string, number> | null }).checkpointSummary;
  if (!cs || cs.unitsTotal === 0) {
    return <Progress value={job.progressPercent} />;
  }
  const total = cs.unitsTotal as number;
  const reused = cs.unitsReused as number;
  const fresh = (cs.unitsSucceeded as number) - reused;
  const failed = cs.unitsFailed as number;
  const pending = total - (cs.unitsSucceeded as number) - failed;

  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;

  return (
    <div className="w-32 h-2 rounded-full overflow-hidden flex bg-gray-200" title={`${cs.unitsSucceeded}/${total} done · ${reused} reused · ${failed} failed`}>
      {reused > 0 && <div className="h-full bg-blue-400" style={{ width: pct(reused) }} />}
      {fresh > 0 && <div className="h-full bg-green-500" style={{ width: pct(fresh) }} />}
      {failed > 0 && <div className="h-full bg-red-400" style={{ width: pct(failed) }} />}
      {pending > 0 && <div className="h-full bg-gray-300" style={{ width: pct(pending) }} />}
    </div>
  );
}

/** Expandable completion summary card — shown only for COMPLETED runs with checkpoint data. */
function CompletionSummary({ jobId, onOpenCheckpoints }: { jobId: string; onOpenCheckpoints: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const jobQuery = useGetJobRun(jobId, { query: { queryKey: ['job-run-detail', jobId], enabled: expanded } });

  const job = jobQuery.data as (JobRun & { checkpointSummary?: Record<string, number | string> | null }) | undefined;
  const cs = job?.checkpointSummary;

  if (!expanded) {
    return (
      <button
        type="button"
        className="mt-1 text-[11px] text-gray-400 hover:text-gray-600 flex items-center gap-1"
        onClick={() => setExpanded(true)}
      >
        <ChevronRight className="h-3 w-3" /> Summary
      </button>
    );
  }

  return (
    <div className="mt-2 rounded border border-gray-100 bg-gray-50 p-2 text-xs text-gray-600 space-y-1">
      <button type="button" className="flex items-center gap-1 font-medium text-gray-700" onClick={() => setExpanded(false)}>
        <ChevronDown className="h-3 w-3" /> Completion summary
      </button>
      {jobQuery.isLoading ? <p className="text-gray-400">Loading…</p> : cs ? (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-0.5">
            <span>{cs.unitsSucceeded} units done</span>
            {(cs.unitsReused as number) > 0 && <span className="text-blue-600">{cs.unitsReused} reused</span>}
            {(cs.unitsFailed as number) > 0 && <span className="text-red-600">{cs.unitsFailed} failed</span>}
            {(cs.aiCallsAvoided as number) > 0 && <span className="text-green-600">{cs.aiCallsAvoided} AI calls avoided</span>}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5">
            <button type="button" className="underline underline-offset-2 text-gray-500 hover:text-gray-700" onClick={onOpenCheckpoints}>
              <ListChecks className="inline h-3 w-3 mr-0.5" />View checkpoints
            </button>
            {job?.projectId && (
              <Link href={`/projects/${job.projectId}`} className="underline underline-offset-2 text-gray-500 hover:text-gray-700">
                <ExternalLink className="inline h-3 w-3 mr-0.5" />Open project
              </Link>
            )}
          </div>
        </>
      ) : (
        <span className="text-gray-400">No checkpoint data.</span>
      )}
    </div>
  );
}

/**
 * "My Jobs" / "Workspace Jobs" — every execution attempt (job_run), not
 * just the current state of its project. A project can show up here
 * multiple times across its lifetime (original run, a resumed
 * continuation, a retried stage) because each is a separately owned,
 * separately controllable attempt — see job_runs schema doc.
 */
export function JobsPage() {
  const { toast } = useToast();
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [auditTrailFor, setAuditTrailFor] = useState<string | null>(null);
  const [checkpointsFor, setCheckpointsFor] = useState<string | null>(null);

  const jobs = useListJobRuns(
    { scope },
    {
      query: {
        queryKey: ['job-runs', scope],
        refetchInterval: (query) =>
          query.state.data?.some((j: JobRun) => j.status === 'RUNNING' || j.status === 'QUEUED') ? 2000 : 10000,
      },
    },
  );
  const pause = usePauseJobRun();
  const cancel = useCancelJobRun();
  const resume = useResumeJobRun();
  const retry = useRetryJobRun();
  const retryFailedUnits = useRetryFailedUnits();
  const fullRebuild = useReauditProject();

  function handleError(action: string, error: unknown) {
    const body = (error as { response?: { data?: { error?: string; recommendation?: string; reasons?: string[] } } })?.response?.data;
    toast({
      title: `Could not ${action}`,
      description: body?.recommendation === 'full_rebuild'
        ? `This run isn't safely resumable — start a Full Rebuild instead.${body.reasons?.length ? ' ' + body.reasons.join(' ') : ''}`
        : body?.error ?? (error instanceof Error ? error.message : 'Unknown error'),
      variant: 'destructive',
    });
  }

  function handleExportDiagnostic(jobId: string) {
    fetch(getGetJobRunDiagnosticUrl(jobId), { credentials: 'include' })
      .then((r) => {
        if (!r.ok) throw new Error(`Export failed (${r.status})`);
        return r.blob();
      })
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `job-run-${jobId}-diagnostic.json`;
        a.click();
        URL.revokeObjectURL(url);
      })
      .catch((e) => handleError('export diagnostic', e));
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Jobs</h1>
          <p className="mt-1 text-sm text-gray-500">
            Every analysis run, who started it, and its live pause/resume/retry/cancel controls.
          </p>
        </div>
        <Tabs value={scope} onValueChange={(v) => setScope(v as 'mine' | 'all')}>
          <TabsList>
            <TabsTrigger value="mine">My Jobs</TabsTrigger>
            <TabsTrigger value="all">Workspace Jobs</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Progress bar legend */}
      <div className="flex items-center gap-4 text-xs text-gray-500">
        <div className="flex items-center gap-1"><span className="inline-block h-2 w-4 rounded bg-blue-400" /> Reused</div>
        <div className="flex items-center gap-1"><span className="inline-block h-2 w-4 rounded bg-green-500" /> Completed</div>
        <div className="flex items-center gap-1"><span className="inline-block h-2 w-4 rounded bg-red-400" /> Failed</div>
        <div className="flex items-center gap-1"><span className="inline-block h-2 w-4 rounded bg-gray-300" /> Remaining</div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Progress</TableHead>
                <TableHead>Initiated by</TableHead>
                <TableHead>Started</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobs.isError && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-red-600 py-10">
                    {scope === 'all'
                      ? "You don't have permission to view Workspace Jobs."
                      : 'Failed to load jobs.'}
                  </TableCell>
                </TableRow>
              )}
              {!jobs.isError && jobs.data?.length ? (
                jobs.data.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell>
                      <Link href={`/projects/${job.projectId}`} className="font-medium text-gray-900 hover:underline">
                        {job.projectId}
                      </Link>
                      <div className="text-xs text-gray-500">
                        {job.analysisMode}
                        {job.resumedFromJobRunId && ' · resumed'}
                        {job.retryOfJobRunId && ' · retry'}
                        {job.backfilled && ' · backfilled'}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_TONE[job.status] ?? 'outline'}>{job.status}</Badge>
                      {job.currentPhase && (
                        <div className="text-xs text-gray-500 mt-1">{humanizeLifecycleStatus(job.currentPhase)}</div>
                      )}
                    </TableCell>
                    <TableCell className="w-40">
                      <SegmentedProgressBar job={job} />
                      {(job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_WARNINGS') && (
                        <CompletionSummary jobId={job.id} onOpenCheckpoints={() => setCheckpointsFor(job.id)} />
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-gray-500">{job.initiatedBy}</TableCell>
                    <TableCell className="text-sm text-gray-500 whitespace-nowrap">
                      {formatDate(job.startedAt ?? job.initiatedAt)}
                    </TableCell>
                    <TableCell className="text-right space-x-1 whitespace-nowrap">
                      {(job.status === 'RUNNING' || job.status === 'QUEUED') && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={pause.isPending}
                            onClick={() =>
                              pause.mutate(
                                { id: job.id },
                                { onError: (e) => handleError('pause job', e), onSuccess: () => jobs.refetch() },
                              )
                            }
                          >
                            <Pause className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={cancel.isPending}
                            onClick={() =>
                              cancel.mutate(
                                { id: job.id },
                                { onError: (e) => handleError('cancel job', e), onSuccess: () => jobs.refetch() },
                              )
                            }
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                      {job.status === 'PAUSED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={resume.isPending}
                          onClick={() =>
                            resume.mutate(
                              { id: job.id },
                              {
                                onError: (e) => handleError('resume job', e),
                                onSuccess: () => {
                                  toast({ title: 'Job resumed' });
                                  jobs.refetch();
                                },
                              },
                            )
                          }
                        >
                          {resume.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                        </Button>
                      )}
                      {job.status === 'FAILED' && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            title="Retry (new job run, resumes from last checkpointed stage)"
                            disabled={retry.isPending}
                            onClick={() =>
                              retry.mutate(
                                { id: job.id },
                                {
                                  onError: (e) => handleError('retry job', e),
                                  onSuccess: (result) => {
                                    const metrics = (result as { checkpointMetrics?: { unitsReused: number; aiCallsAvoided: number } }).checkpointMetrics;
                                    toast({
                                      title: 'Retry started',
                                      description: metrics
                                        ? `Reused ${metrics.unitsReused} already-succeeded unit(s), avoiding ${metrics.aiCallsAvoided} AI call(s).`
                                        : undefined,
                                    });
                                    jobs.refetch();
                                  },
                                },
                              )
                            }
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            title="Retry only the failed units, in place"
                            disabled={retryFailedUnits.isPending}
                            onClick={() =>
                              retryFailedUnits.mutate(
                                { id: job.id },
                                {
                                  onError: (e) => handleError('retry failed units', e),
                                  onSuccess: (result) => {
                                    toast({ title: 'Failed units re-queued', description: `${result.unitsQueued} unit(s) queued for retry.` });
                                    jobs.refetch();
                                  },
                                },
                              )
                            }
                          >
                            Retry Failed Units
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            title="Discard this run's checkpoints and start over from scratch"
                            disabled={fullRebuild.isPending}
                            onClick={() =>
                              fullRebuild.mutate(
                                { id: job.projectId, data: {} },
                                {
                                  onError: (e) => handleError('start full rebuild', e),
                                  onSuccess: () => {
                                    toast({ title: 'Full Rebuild started' });
                                    jobs.refetch();
                                  },
                                },
                              )
                            }
                          >
                            Full Rebuild
                          </Button>
                        </>
                      )}
                      {(job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_WARNINGS') && job.projectId && (
                        <Link href={`/projects/${job.projectId}/exports`}>
                          <Button size="sm" variant="outline" title="Open generated reports for this project">
                            Open Reports
                          </Button>
                        </Link>
                      )}
                      <Button size="sm" variant="ghost" title="View checkpoints" onClick={() => setCheckpointsFor(job.id)}>
                        <ListChecks className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="ghost" title="Export job diagnostic" onClick={() => handleExportDiagnostic(job.id)}>
                        <Download className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="ghost" title="Audit trail" onClick={() => setAuditTrailFor(job.id)}>
                        <History className="h-3.5 w-3.5" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : !jobs.isError ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-gray-400 py-10">
                    {jobs.isLoading ? 'Loading…' : 'No jobs yet.'}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {auditTrailFor && <AuditTrailDialog jobRunId={auditTrailFor} onClose={() => setAuditTrailFor(null)} />}
      {checkpointsFor && <CheckpointsDialog jobRunId={checkpointsFor} onClose={() => setCheckpointsFor(null)} />}
    </div>
  );
}
