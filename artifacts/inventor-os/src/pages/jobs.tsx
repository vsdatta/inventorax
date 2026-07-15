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
import { Pause, Play, RotateCcw, X, History, Loader2, ListChecks, Download } from 'lucide-react';

const CHECKPOINT_STATUS_TONE: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  SUCCEEDED: 'default',
  FAILED: 'destructive',
  RUNNING: 'secondary',
  PENDING: 'outline',
  SKIPPED: 'outline',
  INVALIDATED: 'outline',
};

function CheckpointsDialog({ jobRunId, onClose }: { jobRunId: string; onClose: () => void }) {
  const checkpoints = useGetJobRunCheckpoints(jobRunId, { query: { queryKey: ['job-run-checkpoints', jobRunId] } });
  const rows: JobCheckpoint[] = checkpoints.data ?? [];
  const succeeded = rows.filter((c) => c.status === 'SUCCEEDED').length;
  const failed = rows.filter((c) => c.status === 'FAILED').length;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Checkpoints</DialogTitle>
        </DialogHeader>
        {!checkpoints.isLoading && rows.length > 0 && (
          <p className="text-sm text-gray-500">
            {succeeded} succeeded, {failed} failed, {rows.length - succeeded - failed} pending/other — out of {rows.length} total units.
          </p>
        )}
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {checkpoints.isLoading && <p className="text-sm text-gray-500">Loading…</p>}
          {!checkpoints.isLoading && rows.length === 0 && (
            <p className="text-sm text-gray-500">
              No checkpoint units recorded for this run (it may predate granular checkpointing).
            </p>
          )}
          {rows.map((c) => (
            <div key={c.id} className="flex items-center justify-between text-sm border-b border-gray-100 pb-2">
              <div>
                <div className="font-mono text-xs text-gray-800">
                  {c.phase} · {c.unitType} · {c.unitKey}
                </div>
                {c.errorMessage && <div className="text-xs text-red-600 mt-0.5">{c.errorMessage}</div>}
              </div>
              <div className="flex items-center gap-2">
                {c.attempt > 1 && <span className="text-xs text-gray-400">attempt {c.attempt}</span>}
                <Badge variant={CHECKPOINT_STATUS_TONE[c.status] ?? 'outline'}>{c.status}</Badge>
              </div>
            </div>
          ))}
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
                    <TableCell className="w-32">
                      <Progress value={job.progressPercent} />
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
