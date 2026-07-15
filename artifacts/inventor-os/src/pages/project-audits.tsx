import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import {
  useListProjects,
  useCreateProject,
  useRequestUploadUrl,
  useCreateSource,
  useReauditProject,
  useReevaluateProject,
  useAnalyzeProjectChanges,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone, sha256Hex, humanizeLifecycleStatus, isProjectAuditSparse } from '@/lib/format';
import { Upload, Loader2, RotateCcw, History, GitCompare, ScanSearch, AlertTriangle } from 'lucide-react';

const COMPLETED_STATUSES = new Set(['completed', 'completed_with_warnings']);

function needsCodeIntelRescan(p: { status: string; codeSymbolCount?: number }): boolean {
  return COMPLETED_STATUSES.has(p.status) && (p.codeSymbolCount ?? 0) === 0;
}

export function ProjectAuditsPage() {
  const projects = useListProjects({
    query: {
      queryKey: ['project-audits-list'],
      refetchInterval: (query) => (query.state.data?.some((p: { status: string }) => p.status === 'running') ? 2500 : false),
    },
  });
  const requestUploadUrl = useRequestUploadUrl();
  const createSource = useCreateSource();
  const createProject = useCreateProject();
  const reaudit = useReauditProject();
  const reevaluate = useReevaluateProject();
  const analyzeChanges = useAnalyzeProjectChanges();
  const [uploading, setUploading] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [actioningId, setActioningId] = useState<string | null>(null);
  const [bulkBackfilling, setBulkBackfilling] = useState(false);
  const [includeExcludedPaths, setIncludeExcludedPaths] = useState(false);
  const [lowDataView, setLowDataView] = useState<'all' | 'first' | 'only'>('all');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const flaggedProjects = (projects.data ?? []).filter(needsCodeIntelRescan);

  const sparseCount = (projects.data ?? []).filter((p) => isProjectAuditSparse(p)).length;

  // If a filter/sort mode that depends on sparse projects existing becomes
  // stale (e.g. the last low-data project gets backfilled while "Low-data
  // projects only" is selected), fall back to "All projects" automatically
  // so founders are never left staring at an empty list with no way back.
  useEffect(() => {
    if (sparseCount === 0 && lowDataView !== 'all') {
      setLowDataView('all');
    }
  }, [sparseCount, lowDataView]);

  const visibleProjects = (() => {
    const all = projects.data ?? [];
    if (lowDataView === 'only') return all.filter((p) => isProjectAuditSparse(p));
    if (lowDataView === 'first') {
      return [...all].sort((a, b) => Number(isProjectAuditSparse(b)) - Number(isProjectAuditSparse(a)));
    }
    return all;
  })();

  function friendlyErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : 'An unexpected error occurred.';
    if (message.toLowerCase().includes('re-upload')) {
      return `${message} Use "Upload ZIP & audit" above with the same project to start a fresh version.`;
    }
    return message;
  }

  async function runAction(projectId: string, action: 'reaudit' | 'reevaluate' | 'changes') {
    setActioningId(projectId);
    try {
      const mutation = action === 'reaudit' ? reaudit : action === 'reevaluate' ? reevaluate : analyzeChanges;
      await mutation.mutateAsync(
        action === 'reevaluate' ? { id: projectId } : { id: projectId, data: { includeExcludedPaths } },
      );
      toast({ title: 'Started', description: `New analysis run created for this project.` });
      await projects.refetch();
    } catch (error) {
      toast({
        title: action === 'reaudit' ? 'Re-Audit failed to start' : action === 'reevaluate' ? 'Re-Evaluate failed to start' : 'Analyze Changes Only failed to start',
        description: friendlyErrorMessage(error),
        variant: 'destructive',
      });
    } finally {
      setActioningId(null);
    }
  }

  async function backfillAllFlagged() {
    const targets = flaggedProjects;
    if (targets.length === 0) return;
    setBulkBackfilling(true);
    try {
      const results = await Promise.allSettled(
        targets.map((p) => reevaluate.mutateAsync({ id: p.id })),
      );
      const succeeded = results.filter((r) => r.status === 'fulfilled').length;
      const failed = results.length - succeeded;
      toast({
        title: failed === 0 ? 'Backfill started for all flagged projects' : 'Backfill started with some failures',
        description: `${succeeded} of ${targets.length} project(s) queued for re-evaluation.${failed > 0 ? ` ${failed} failed to start.` : ''}`,
        variant: failed > 0 ? 'destructive' : undefined,
      });
      await projects.refetch();
    } finally {
      setBulkBackfilling(false);
    }
  }

  async function handleFile(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    if (!file.name.endsWith('.zip')) {
      toast({ title: 'Project audits require a .zip archive', variant: 'destructive' });
      return;
    }
    setUploading(true);
    try {
      const { uploadURL, objectPath } = await requestUploadUrl.mutateAsync({
        data: { name: file.name, size: file.size, contentType: 'application/zip' },
      });
      const putResponse = await fetch(uploadURL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/zip' },
        body: file,
      });
      if (!putResponse.ok) throw new Error('Upload failed');
      const sha256 = await sha256Hex(file);
      const source = await createSource.mutateAsync({
        data: {
          filename: file.name,
          mimeType: 'application/zip',
          sizeBytes: file.size,
          sha256,
          objectPath,
          sourceType: 'zip',
        },
      });
      await createProject.mutateAsync({
        data: { sourceId: source.id, name: projectName || file.name.replace(/\.zip$/, ''), includeExcludedPaths },
      });
      await projects.refetch();
      setProjectName('');
      toast({ title: 'Forensic audit started', description: 'Static analysis is running in the background.' });
    } catch (error) {
      toast({
        title: 'Failed to start audit',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Project Forensic Audits</h1>
          <p className="mt-1 text-sm text-gray-500">
            Upload a project ZIP for static, read-only architecture and security analysis. Nothing is ever executed.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {projects.data && projects.data.length > 0 && (
            <Select
              value={lowDataView}
              onValueChange={(v) => {
                if (v === 'all' || v === 'first' || v === 'only') setLowDataView(v);
              }}
            >
              <SelectTrigger className="w-56" title="Sort or filter by low-data status">
                <SelectValue placeholder="All projects" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All projects</SelectItem>
                <SelectItem value="first" disabled={sparseCount === 0}>
                  Low-data projects first
                </SelectItem>
                <SelectItem value="only" disabled={sparseCount === 0}>
                  Low-data projects only {sparseCount > 0 ? `(${sparseCount})` : ''}
                </SelectItem>
              </SelectContent>
            </Select>
          )}
          {flaggedProjects.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="border-amber-300 text-amber-800 hover:bg-amber-50 shrink-0"
              disabled={bulkBackfilling}
              onClick={backfillAllFlagged}
            >
              {bulkBackfilling ? (
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              ) : (
                <ScanSearch className="h-3.5 w-3.5 mr-1.5" />
              )}
              Backfill all flagged projects ({flaggedProjects.length})
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="pt-6 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-48">
            <label className="text-sm font-medium text-gray-700">Project name (optional)</label>
            <Input
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="e.g. Legacy patent-tracker prototype"
              className="mt-1"
            />
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip"
            className="hidden"
            onChange={(e) => handleFile(e.target.files)}
          />
          <div className="flex flex-col items-start gap-1">
            <Button onClick={() => fileInputRef.current?.click()} disabled={uploading}>
              {uploading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Upload className="h-4 w-4 mr-2" />}
              Upload ZIP &amp; audit
            </Button>
            <p className="text-xs text-gray-500">Only .zip archives are supported.</p>
          </div>
          <div className="flex items-center gap-1.5 mb-0.5">
            <Checkbox
              id="include-excluded-paths-audits"
              checked={includeExcludedPaths}
              onCheckedChange={(v) => setIncludeExcludedPaths(v === true)}
            />
            <Label htmlFor="include-excluded-paths-audits" className="text-xs font-normal text-gray-500 max-w-64">
              Include excluded paths (node_modules, vendor, build output, coverage, caches, .git, lockfiles) —
              applies to new uploads and per-row Re-Audit / Analyze Changes Only
            </Label>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Files</TableHead>
                <TableHead>Evidence</TableHead>
                <TableHead>Candidates</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Started</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleProjects.length ? (
                visibleProjects.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      <Link href={`/projects/${p.id}`} className="font-medium text-gray-900 underline underline-offset-2">
                        {p.name}
                      </Link>
                      {isProjectAuditSparse(p) && (
                        <span
                          className="ml-1.5 inline-flex align-middle"
                          title="This project has little to no analyzed data"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                        </span>
                      )}
                      {p.status === 'running' && (
                        <div className="mt-1.5 max-w-40">
                          <Progress value={p.totalBatches ? Math.round((p.completedBatches / p.totalBatches) * 100) : 10} />
                          <p className="text-xs text-gray-400 mt-0.5">
                            {p.currentPhase ? humanizeLifecycleStatus(p.currentPhase) : 'starting…'}
                          </p>
                        </div>
                      )}
                      {p.error && (
                        <p className="mt-1 text-xs text-red-600 max-w-64">{p.error}</p>
                      )}
                      {needsCodeIntelRescan(p) && (
                        <div className="mt-1.5 flex items-center gap-1 text-xs text-amber-700">
                          <ScanSearch className="h-3 w-3" />
                          <span>Needs code-intelligence re-scan</span>
                        </div>
                      )}
                      {Array.isArray((p as { excludedFileSummary?: unknown }).excludedFileSummary) &&
                        ((p as { excludedFileSummary?: Array<{ label: string; count: number }> }).excludedFileSummary?.length ?? 0) > 0 && (
                          <p className="mt-1 text-xs text-gray-400 max-w-64">
                            Excluded: {(p as { excludedFileSummary: Array<{ label: string; count: number }> }).excludedFileSummary
                              .map((c) => `${c.label} (${c.count})`)
                              .join(', ')}
                          </p>
                        )}
                      {isProjectAuditSparse(p) && p.status !== 'running' && (
                        <p className="mt-1 flex items-center gap-1 text-xs text-amber-700 max-w-64">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          Little to no analyzed data
                        </p>
                      )}
                    </TableCell>
                    <TableCell><Badge variant={statusTone(p.status)}>{p.status}</Badge></TableCell>
                    <TableCell className="text-gray-500">{p.fileCount ?? '—'}</TableCell>
                    <TableCell className="text-gray-500">{p.evidenceCount ?? 0}</TableCell>
                    <TableCell className="text-gray-500">{p.candidateCount ?? 0}</TableCell>
                    <TableCell className="text-gray-500">v{p.versionNumber}</TableCell>
                    <TableCell className="text-gray-500">{formatDate(p.createdAt)}</TableCell>
                    <TableCell>
                      {p.status === 'running' ? (
                        <span className="text-xs text-gray-400">In progress</span>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          {needsCodeIntelRescan(p) && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="border-amber-300 text-amber-800 hover:bg-amber-50"
                              title="Backfill code intelligence via Re-Evaluate"
                              disabled={actioningId === p.id || bulkBackfilling}
                              onClick={() => runAction(p.id, 'reevaluate')}
                            >
                              <ScanSearch className="h-3.5 w-3.5 mr-1.5" />
                              Backfill code intel
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            title="Full re-audit from the raw archive"
                            disabled={actioningId === p.id || bulkBackfilling}
                            onClick={() => runAction(p.id, 'reaudit')}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            title="Re-evaluate using retained intelligence"
                            disabled={actioningId === p.id || bulkBackfilling}
                            onClick={() => runAction(p.id, 'reevaluate')}
                          >
                            <History className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            title="Analyze changes only"
                            disabled={actioningId === p.id || bulkBackfilling}
                            onClick={() => runAction(p.id, 'changes')}
                          >
                            <GitCompare className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-gray-400 py-10">
                    {projects.isLoading
                      ? 'Loading…'
                      : lowDataView === 'only'
                        ? 'No low-data projects.'
                        : 'No project audits yet.'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
