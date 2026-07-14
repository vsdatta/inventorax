import { useParams, Link } from 'wouter';
import { useState } from 'react';
import {
  useGetProject,
  useListCandidates,
  useListProjectBatches,
  useReauditProject,
  useReevaluateProject,
  useAnalyzeProjectChanges,
  useGetSource,
} from '@workspace/api-client-react';
import type { Project, InventionCandidate } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { formatBytes, formatDate, statusTone, humanizeLifecycleStatus } from '@/lib/format';
import { ArrowLeft, RotateCcw, History, GitCompare, AlertTriangle } from 'lucide-react';
import { ProjectCodeIntelligenceSection } from './project-code-intelligence';

function JsonBlock({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <p className="text-sm text-gray-400">None recorded.</p>;
  }
  if (typeof value === 'object' && 'summary' in (value as Record<string, unknown>)) {
    const v = value as { summary?: string; fileTypeCounts?: Record<string, number> };
    return (
      <div className="space-y-2 text-sm text-gray-700">
        {v.summary && <p className="whitespace-pre-wrap">{v.summary}</p>}
        {v.fileTypeCounts && (
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(v.fileTypeCounts).map(([ext, count]) => (
              <Badge key={ext} variant="outline">{ext} × {count}</Badge>
            ))}
          </div>
        )}
      </div>
    );
  }
  return (
    <pre className="text-xs text-gray-600 whitespace-pre-wrap bg-gray-50 rounded p-3 max-h-64 overflow-auto">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function friendlyErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : 'An unexpected error occurred.';
  if (message.toLowerCase().includes('re-upload')) {
    return `${message} Go to Project Audits and upload the archive again to start a fresh version.`;
  }
  return message;
}

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { toast } = useToast();
  const project = useGetProject<Project>(id ?? '', {
    query: {
      enabled: Boolean(id),
      queryKey: ['project', id],
      refetchInterval: (query) => (query.state.data?.status === 'running' ? 2000 : false),
    },
  });
  const candidates = useListCandidates<InventionCandidate[]>(
    { projectId: id },
    { query: { enabled: Boolean(id), queryKey: ['project-candidates', id] } },
  );
  const batches = useListProjectBatches(id ?? '', {
    query: {
      enabled: Boolean(id) && project.data?.status === 'running',
      queryKey: ['project-batches', id],
      refetchInterval: (query) => (project.data?.status === 'running' ? 2000 : false),
    },
  });
  const source = useGetSource(project.data?.sourceId ?? '', {
    query: { enabled: Boolean(project.data?.sourceId), queryKey: ['project-source', project.data?.sourceId] },
  });
  const reaudit = useReauditProject();
  const reevaluate = useReevaluateProject();
  const analyzeChanges = useAnalyzeProjectChanges();
  const [includeExcludedPaths, setIncludeExcludedPaths] = useState(false);

  if (project.isLoading) return <p className="text-gray-500">Loading…</p>;
  if (!project.data) return <p className="text-gray-500">Project not found.</p>;
  const p = project.data;

  const securityFindings = Array.isArray(p.securityFindings) ? p.securityFindings as Array<{ severity: string; file: string; description: string }> : [];
  const missingEvidence = Array.isArray(p.missingEvidence) ? p.missingEvidence as string[] : [];
  const duplicateMatches = Array.isArray(p.duplicateMatches) ? p.duplicateMatches as Array<{ candidateTitle: string; inventionId: string; similarity: number }> : [];
  const rawGone = Boolean(source.data?.rawDeletedAt);
  const hasRetained = Boolean((p as Project & { retainedIntelligence?: unknown }).retainedIntelligence);
  const isRunning = p.status === 'running';
  const isCompleted = p.status === 'completed' || p.status === 'completed_with_warnings';
  const needsCodeIntelRescan = isCompleted && ((p as Project & { codeSymbolCount?: number }).codeSymbolCount ?? 0) === 0;

  const retained = (p as Project & { retainedIntelligence?: { inventory?: Array<{ unchanged?: boolean }> } }).retainedIntelligence;
  const inventoryEntries = retained?.inventory ?? [];
  const unchangedFileCount = inventoryEntries.filter((f) => f.unchanged).length;
  const changedFileCount = inventoryEntries.length - unchangedFileCount;
  const isChangesOnly = p.analysisMode === 'changes_only';
  const excludedFileSummary = Array.isArray((p as Project & { excludedFileSummary?: unknown }).excludedFileSummary)
    ? ((p as Project & { excludedFileSummary?: Array<{ id: string; label: string; count: number }> }).excludedFileSummary ?? [])
    : [];

  async function runAction(action: 'reaudit' | 'reevaluate' | 'changes') {
    try {
      const mutation = action === 'reaudit' ? reaudit : action === 'reevaluate' ? reevaluate : analyzeChanges;
      await mutation.mutateAsync(
        action === 'reevaluate' ? { id: p.id } : { id: p.id, data: { includeExcludedPaths } },
      );
      toast({ title: 'Started', description: 'A new analysis run was created for this project.' });
      project.refetch();
    } catch (error) {
      toast({
        title: action === 'reaudit' ? 'Re-Audit failed to start' : action === 'reevaluate' ? 'Re-Evaluate failed to start' : 'Analyze Changes Only failed to start',
        description: friendlyErrorMessage(error),
        variant: 'destructive',
      });
    }
  }

  return (
    <div className="space-y-6">
      <Link href="/projects" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900">
        <ArrowLeft className="h-4 w-4" /> Back to project audits
      </Link>

      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{p.name}</h1>
          <p className="mt-1 text-sm text-gray-500">
            {p.fileCount ?? 0} files · {formatBytes(p.totalSizeBytes)} · version {p.versionNumber} · started {formatDate(p.createdAt)}
          </p>
          {isChangesOnly && isCompleted && inventoryEntries.length > 0 && (
            <p className="mt-1 text-xs text-gray-500">
              Analyze Changes Only: {changedFileCount} file{changedFileCount === 1 ? '' : 's'} reprocessed,{' '}
              {unchangedFileCount} unchanged and reused from the previous version.
            </p>
          )}
          {excludedFileSummary.length > 0 && (
            <p className="mt-1 text-xs text-gray-500">
              Excluded by default: {excludedFileSummary.map((c) => `${c.label} (${c.count})`).join(', ')} —
              not counted in the file total above.
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-2">
            <Badge variant={statusTone(p.status)}>{p.status}</Badge>
            {needsCodeIntelRescan && (
              <Badge variant="outline" className="border-amber-300 text-amber-800">
                Needs code-intelligence re-scan
              </Badge>
            )}
            {!isRunning && (
              <>
                <Button size="sm" variant="outline" disabled={rawGone} title="Full re-audit from the raw archive" onClick={() => runAction('reaudit')}>
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Re-Audit
                </Button>
                <Button size="sm" variant="outline" disabled={!hasRetained} title="Re-evaluate using retained intelligence" onClick={() => runAction('reevaluate')}>
                  <History className="h-3.5 w-3.5 mr-1.5" /> Re-Evaluate
                </Button>
                <Button size="sm" variant="outline" disabled={rawGone} title="Analyze changes only" onClick={() => runAction('changes')}>
                  <GitCompare className="h-3.5 w-3.5 mr-1.5" /> Analyze Changes Only
                </Button>
              </>
            )}
          </div>
          {!isRunning && (
            <div className="flex items-center gap-1.5">
              <Checkbox
                id="include-excluded-paths-detail"
                checked={includeExcludedPaths}
                onCheckedChange={(v) => setIncludeExcludedPaths(v === true)}
              />
              <Label htmlFor="include-excluded-paths-detail" className="text-xs font-normal text-gray-500">
                Include excluded paths on next Re-Audit / Analyze Changes Only
              </Label>
            </div>
          )}
        </div>
      </div>

      {isRunning && (
        <Card>
          <CardHeader><CardTitle>Live progress</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium text-gray-900">
                {p.currentPhase ? humanizeLifecycleStatus(p.currentPhase) : 'starting…'}
              </span>
              <span className="text-gray-500">{p.completedBatches} / {p.totalBatches ?? '—'} batches</span>
            </div>
            <Progress value={p.totalBatches ? Math.round((p.completedBatches / p.totalBatches) * 100) : 10} />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs text-gray-600">
              <div>Warnings: {p.warningCount}</div>
              <div>Failures: {p.failureCount}</div>
              <div>Evidence: {p.evidenceCount}</div>
              <div>Candidates: {p.candidateCount}</div>
            </div>
            {(batches.data?.length ?? 0) > 0 && (
              <div className="pt-2 border-t border-gray-100 space-y-1">
                {batches.data!.slice(-6).map((b) => (
                  <div key={b.id} className="flex items-center justify-between text-xs text-gray-500">
                    <span>{b.phase} · batch {b.batchIndex}</span>
                    <Badge variant={statusTone(b.status)}>{b.status}</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {p.error && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="pt-6 text-sm text-red-700 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              <p>{p.error}</p>
              {rawGone && p.status === 'failed' && (
                <p className="mt-1 text-xs">
                  The raw archive is no longer available (ephemeral retention). Re-upload it via Project Audits to
                  start a fresh version.
                </p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {rawGone && (() => {
        const receipt = (source.data as { rawDeletionReceipt?: { sha256?: string; deletedAt?: string; reason?: string } } | undefined)
          ?.rawDeletionReceipt;
        return (
          <Card>
            <CardHeader><CardTitle className="text-base">Raw archive deletion receipt</CardTitle></CardHeader>
            <CardContent className="text-sm text-gray-600 space-y-1">
              <p>
                The raw archive for this source's ephemeral retention was permanently deleted
                {receipt?.deletedAt ? ` on ${formatDate(receipt.deletedAt)}` : source.data?.rawDeletedAt ? ` on ${formatDate(source.data.rawDeletedAt)}` : ''}.
                Extracted evidence, symbols, and text retained from the audit are unaffected.
              </p>
              <p className="font-mono text-xs text-gray-500">sha256: {receipt?.sha256 ?? source.data?.sha256}</p>
              {receipt?.reason && <p className="text-xs text-gray-500">Reason: {receipt.reason}</p>}
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardHeader><CardTitle>Architecture summary</CardTitle></CardHeader>
        <CardContent><JsonBlock value={p.architectureSummary} /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Database / API surface signals</CardTitle></CardHeader>
        <CardContent><JsonBlock value={p.dbApiMap} /></CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Security findings ({securityFindings.length})</CardTitle></CardHeader>
        <CardContent>
          {securityFindings.length === 0 ? (
            <p className="text-sm text-gray-400">No findings.</p>
          ) : (
            <div className="space-y-2">
              {securityFindings.map((f, i) => (
                <div key={i} className="flex items-start gap-2 text-sm">
                  <Badge variant={f.severity === 'critical' ? 'destructive' : f.severity === 'warning' ? 'secondary' : 'outline'}>
                    {f.severity}
                  </Badge>
                  <div>
                    <span className="font-mono text-xs text-gray-500">{f.file}</span>
                    <p className="text-gray-700">{f.description}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {(missingEvidence.length > 0 || duplicateMatches.length > 0) && (
        <Card>
          <CardHeader><CardTitle>Reconciliation notes</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {missingEvidence.map((m, i) => (
              <p key={i} className="text-amber-700">{m}</p>
            ))}
            {duplicateMatches.map((m, i) => (
              <p key={i} className="text-gray-700">
                Candidate "{m.candidateTitle}" resembles existing invention {m.inventionId} ({Math.round(m.similarity * 100)}% title overlap)
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {p.status !== 'running' && (
        <div>
          <h2 className="text-base font-semibold text-gray-700 mb-3">Code intelligence</h2>
          <ProjectCodeIntelligenceSection
            projectId={p.id}
            canBackfill={needsCodeIntelRescan}
            backfillPending={reevaluate.isPending}
            onBackfill={() => runAction('reevaluate')}
          />
        </div>
      )}

      <Card>
        <CardHeader><CardTitle>Candidate inventions from this project</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {candidates.data?.length ? (
            candidates.data.map((c) => (
              <div key={c.id} className="flex items-center justify-between border-b border-gray-100 py-2 last:border-0">
                <span className="text-sm text-gray-800">{c.title}</span>
                <div className="flex items-center gap-2">
                  <Badge variant={statusTone(c.status)}>{c.status}</Badge>
                  <Link href="/candidates" className="text-xs text-gray-500 underline underline-offset-2">Review</Link>
                </div>
              </div>
            ))
          ) : (
            <p className="text-sm text-gray-400">No candidates extracted yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
