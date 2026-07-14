import { useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import {
  useListSources,
  useListProjects,
  useListDriveFiles,
  useImportDriveFile,
  useRequestUploadUrl,
  useCreateSource,
  useCreateProject,
  useReauditProject,
  useReevaluateProject,
  useAnalyzeProjectChanges,
  useGetProject,
} from '@workspace/api-client-react';
import type { Project, Source, SourceInputSourceType, SourceInputRetentionMode } from '@workspace/api-client-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { formatBytes, formatDate, sha256Hex, sourceTypeFromFilename, statusTone } from '@/lib/format';
import { Loader2, HardDriveDownload, Upload, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';

export type WizardIntent = 'cloud' | 'upload' | 'analyze' | 'reaudit';

const STEP_LABELS = [
  'Select source',
  'Preview scope',
  'Analysis mode',
  'Run',
  'Review findings',
  'Approve',
  'Export',
];

type AnalysisMode = 'new_audit' | 'full_rebuild' | 're_evaluate' | 'changes_only';

interface WizardState {
  step: number;
  sourceId: string | null;
  projectId: string | null; // existing project, for reaudit intent
  file: File | null;
  retentionMode: SourceInputRetentionMode;
  mode: AnalysisMode;
  runningProjectId: string | null; // the project created/updated by this run
  nonZipDone: boolean; // ingestion-only run finished (no project audit applies)
  includeExcludedPaths: boolean; // opt out of the default node_modules/vendor/build/etc. exclude-list
}

const INITIAL_STATE: WizardState = {
  step: 0,
  sourceId: null,
  projectId: null,
  file: null,
  retentionMode: 'ephemeral',
  mode: 'new_audit',
  runningProjectId: null,
  nonZipDone: false,
  includeExcludedPaths: false,
};

function intentTitle(intent: WizardIntent): string {
  switch (intent) {
    case 'cloud':
      return 'Connect Cloud Folder';
    case 'upload':
      return 'Upload Files or Archive';
    case 'analyze':
      return 'Analyze Project or Repository';
    case 'reaudit':
      return 'Re-Audit Existing Source';
  }
}

export function AnalyzeWizard({
  open,
  onOpenChange,
  intent,
  onCompleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  intent: WizardIntent;
  onCompleted?: () => void;
}) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [state, setState] = useState<WizardState>(INITIAL_STATE);
  const [submitError, setSubmitError] = useState<{ message: string; recovery?: () => void; recoveryLabel?: string } | null>(null);

  const sources = useListSources();
  const projects = useListProjects();
  const driveFiles = useListDriveFiles({ query: { enabled: open && intent === 'cloud', queryKey: ['wizard-drive-files'] } });
  const importDriveFile = useImportDriveFile();
  const requestUploadUrl = useRequestUploadUrl();
  const createSource = useCreateSource();
  const createProject = useCreateProject();
  const reaudit = useReauditProject();
  const reevaluate = useReevaluateProject();
  const analyzeChanges = useAnalyzeProjectChanges();

  const runningProject = useGetProject(state.runningProjectId ?? '', {
    query: {
      enabled: Boolean(state.runningProjectId),
      queryKey: ['wizard-project', state.runningProjectId],
      refetchInterval: (query) => (query.state.data?.status === 'running' ? 1500 : false),
    },
  });

  const zipSources = useMemo(() => (sources.data ?? []).filter((s) => s.sourceType === 'zip'), [sources.data]);
  const selectedSource = useMemo(
    () => (sources.data ?? []).find((s) => s.id === state.sourceId) ?? null,
    [sources.data, state.sourceId],
  );
  const selectedProject = useMemo(
    () => (projects.data ?? []).find((p) => p.id === state.projectId) ?? null,
    [projects.data, state.projectId],
  );
  const projectSource = useMemo(
    () => (sources.data ?? []).find((s) => s.id === selectedProject?.sourceId) ?? null,
    [sources.data, selectedProject],
  );

  function reset() {
    setState(INITIAL_STATE);
    setSubmitError(null);
  }

  function close() {
    reset();
    onOpenChange(false);
  }

  function goNext() {
    setSubmitError(null);
    setState((s) => ({ ...s, step: s.step + 1 }));
  }
  function goBack() {
    setSubmitError(null);
    setState((s) => ({ ...s, step: Math.max(0, s.step - 1) }));
  }

  const canProceedFromSelect =
    intent === 'upload' ? Boolean(state.file) : intent === 'reaudit' ? Boolean(state.projectId) : Boolean(state.sourceId);

  async function handleUploadFile(file: File) {
    setState((s) => ({ ...s, file }));
  }

  async function handleImportDrive(fileId: string) {
    try {
      const source = (await importDriveFile.mutateAsync({ data: { fileId } })) as unknown as Source;
      setState((s) => ({ ...s, sourceId: source.id }));
      sources.refetch();
      driveFiles.refetch();
      goNext();
    } catch (error) {
      toast({
        title: 'Drive import failed',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  async function runPipeline() {
    setSubmitError(null);
    try {
      let sourceId = state.sourceId;

      // For upload intent, the source doesn't exist yet — create it now.
      if (intent === 'upload' && state.file) {
        const file = state.file;
        const { uploadURL, objectPath } = await requestUploadUrl.mutateAsync({
          data: { name: file.name, size: file.size, contentType: file.type || 'application/octet-stream' },
        });
        const putResponse = await fetch(uploadURL, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (!putResponse.ok) {
          throw new Error(`The file could not be uploaded to storage (HTTP ${putResponse.status}). Check your connection and try again.`);
        }
        const sha256 = await sha256Hex(file);
        const source = await createSource.mutateAsync({
          data: {
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
            sha256,
            objectPath,
            sourceType: sourceTypeFromFilename(file.name) as SourceInputSourceType,
            retentionMode: state.retentionMode,
          },
        });
        sourceId = source.id;
        sources.refetch();
      }

      if (!sourceId) throw new Error('No source selected.');
      const source = intent === 'upload' ? null : (sources.data ?? []).find((s) => s.id === sourceId);
      const isZip = intent === 'upload' ? sourceTypeFromFilename(state.file?.name ?? '') === 'zip' : source?.sourceType === 'zip';

      if (intent === 'reaudit' && state.projectId) {
        let updated: Project;
        if (state.mode === 're_evaluate') {
          updated = await reevaluate.mutateAsync({ id: state.projectId });
        } else if (state.mode === 'changes_only') {
          updated = await analyzeChanges.mutateAsync({
            id: state.projectId,
            data: { includeExcludedPaths: state.includeExcludedPaths },
          });
        } else {
          updated = await reaudit.mutateAsync({
            id: state.projectId,
            data: { includeExcludedPaths: state.includeExcludedPaths },
          });
        }
        setState((s) => ({ ...s, runningProjectId: updated.id }));
        goNext();
        return;
      }

      if (!isZip) {
        // Non-zip sources are extracted automatically server-side on
        // creation/import; there's no separate "project" audit to run, so
        // stop here with a terminal confirmation instead of advancing into
        // the project-review steps (which require a runningProjectId).
        setState((s) => ({ ...s, nonZipDone: true }));
        sources.refetch();
        return;
      }

      const filenameForName =
        intent === 'upload' ? state.file?.name : source?.filename;
      const project = await createProject.mutateAsync({
        data: {
          sourceId,
          name: (filenameForName ?? 'Untitled project').replace(/\.zip$/i, ''),
          includeExcludedPaths: state.includeExcludedPaths,
        },
      });
      setState((s) => ({ ...s, runningProjectId: project.id }));
      projects.refetch();
      goNext();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      const isConflict = message.toLowerCase().includes('re-upload');
      setSubmitError({
        message,
        recoveryLabel: isConflict ? 'Upload a new archive instead' : undefined,
        recovery: isConflict
          ? () => {
              onOpenChange(false);
              // The caller can react to this via onCompleted with a hint,
              // but the simplest reliable recovery is to let the user
              // reopen with the Upload action, so we just close here.
            }
          : undefined,
      });
    }
  }

  const finalProject = runningProject.data;
  const isTerminal =
    finalProject &&
    ['completed', 'completed_with_warnings', 'failed'].includes(finalProject.status);

  function renderSelectStep() {
    if (intent === 'upload') {
      return (
        <div className="space-y-4">
          <div>
            <Label>File or ZIP archive</Label>
            <Input
              type="file"
              className="mt-1"
              onChange={(e) => e.target.files?.[0] && handleUploadFile(e.target.files[0])}
            />
            {state.file && (
              <p className="mt-1.5 text-xs text-gray-500">
                {state.file.name} · {formatBytes(state.file.size)}
              </p>
            )}
          </div>
          <div>
            <Label>Storage retention</Label>
            <RadioGroup
              value={state.retentionMode}
              onValueChange={(v) => setState((s) => ({ ...s, retentionMode: v as SourceInputRetentionMode }))}
              className="mt-1.5 space-y-2"
            >
              <div className="flex items-start gap-2">
                <RadioGroupItem value="ephemeral" id="ret-ephemeral" className="mt-0.5" />
                <Label htmlFor="ret-ephemeral" className="font-normal">
                  <span className="font-medium text-gray-900">Ephemeral (default)</span> — the raw file is
                  permanently deleted after analysis completes; a deletion receipt is recorded. Findings and
                  extracted intelligence are kept.
                </Label>
              </div>
              <div className="flex items-start gap-2">
                <RadioGroupItem value="retained" id="ret-retained" className="mt-0.5" />
                <Label htmlFor="ret-retained" className="font-normal">
                  <span className="font-medium text-gray-900">Retained</span> — keep the raw file in storage so it
                  can be re-audited later without re-uploading.
                </Label>
              </div>
            </RadioGroup>
          </div>
        </div>
      );
    }

    if (intent === 'cloud') {
      return (
        <div className="space-y-2">
          <p className="text-sm text-gray-500">
            Only files you've explicitly opened or shared with this app are listed — the connection uses a
            scoped grant, not a recursive scan of your whole Drive.
          </p>
          {driveFiles.isLoading && <p className="text-sm text-gray-400">Loading Drive files…</p>}
          {driveFiles.isError && (
            <p className="text-sm text-red-600">
              Could not reach Google Drive. Open or share a file with this app from Drive, then retry.
            </p>
          )}
          {driveFiles.data?.length === 0 && (
            <p className="text-sm text-gray-400">
              No accessible Drive files yet. Open a file with this app from Google Drive to grant access.
            </p>
          )}
          <div className="space-y-1.5 max-h-64 overflow-y-auto">
            {driveFiles.data?.map((f) => (
              <div key={f.id} className="flex items-center justify-between rounded-md border border-gray-100 px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-gray-900">{f.name}</div>
                  <div className="text-xs text-gray-500">{f.mimeType}</div>
                </div>
                {f.alreadyImported ? (
                  <Badge variant="secondary">Already imported</Badge>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => handleImportDrive(f.id)} disabled={importDriveFile.isPending}>
                    Use this file
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (intent === 'analyze') {
      return (
        <div className="space-y-3">
          <Label>Choose a ZIP source to analyze</Label>
          <Select value={state.sourceId ?? undefined} onValueChange={(v) => setState((s) => ({ ...s, sourceId: v }))}>
            <SelectTrigger><SelectValue placeholder="Select a source…" /></SelectTrigger>
            <SelectContent>
              {zipSources.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.filename}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {zipSources.length === 0 && (
            <p className="text-sm text-gray-400">
              No ZIP archives ingested yet. Use "Upload Files or Archive" first.
            </p>
          )}
        </div>
      );
    }

    // reaudit
    return (
      <div className="space-y-3">
        <Label>Choose an existing project</Label>
        <Select value={state.projectId ?? undefined} onValueChange={(v) => setState((s) => ({ ...s, projectId: v }))}>
          <SelectTrigger><SelectValue placeholder="Select a project…" /></SelectTrigger>
          <SelectContent>
            {(projects.data ?? []).map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name} (v{p.versionNumber})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {(projects.data ?? []).length === 0 && (
          <p className="text-sm text-gray-400">No project audits exist yet.</p>
        )}
      </div>
    );
  }

  function renderPreviewStep() {
    if (intent === 'reaudit' && selectedProject) {
      return (
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-gray-500">Project</span><span className="font-medium text-gray-900">{selectedProject.name}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Current status</span><Badge variant={statusTone(selectedProject.status)}>{selectedProject.status}</Badge></div>
          <div className="flex justify-between"><span className="text-gray-500">Files analyzed</span><span>{selectedProject.fileCount ?? '—'}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Candidates found</span><span>{selectedProject.candidateCount}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Retention</span><span>{selectedProject.retentionMode}</span></div>
          <div className="flex justify-between">
            <span className="text-gray-500">Raw archive</span>
            <span>{projectSource?.rawDeletedAt ? `Deleted ${formatDate(projectSource.rawDeletedAt)}` : 'Present'}</span>
          </div>
        </div>
      );
    }
    if (intent === 'upload' && state.file) {
      return (
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-gray-500">Filename</span><span className="font-medium text-gray-900">{state.file.name}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Type</span><span>{sourceTypeFromFilename(state.file.name)}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Size</span><span>{formatBytes(state.file.size)}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Retention</span><span>{state.retentionMode}</span></div>
        </div>
      );
    }
    if (selectedSource) {
      return (
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span className="text-gray-500">Filename</span><span className="font-medium text-gray-900">{selectedSource.filename}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Type</span><span>{selectedSource.sourceType}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Size</span><span>{formatBytes(selectedSource.sizeBytes)}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">Retention</span><span>{selectedSource.retentionMode}</span></div>
          <div className="flex justify-between"><span className="text-gray-500">SHA-256</span><span className="font-mono text-xs">{selectedSource.sha256.slice(0, 16)}…</span></div>
        </div>
      );
    }
    return <p className="text-sm text-gray-400">Nothing to preview yet.</p>;
  }

  function renderExcludeToggle() {
    return (
      <div className="flex items-start gap-2 rounded-md border border-gray-200 bg-gray-50 p-3 mt-3">
        <Checkbox
          id="include-excluded-paths"
          checked={state.includeExcludedPaths}
          onCheckedChange={(v) => setState((s) => ({ ...s, includeExcludedPaths: v === true }))}
          className="mt-0.5"
        />
        <Label htmlFor="include-excluded-paths" className="font-normal">
          <span className="font-medium text-gray-900">Include excluded paths</span> — by default, common
          non-source noise (node_modules, vendor, build/dist output, coverage, caches, .git, lockfiles) is
          dropped before analysis. Check this to analyze them anyway for this run.
        </Label>
      </div>
    );
  }

  function renderModeStep() {
    if (intent !== 'reaudit') {
      return (
        <div>
          <p className="text-sm text-gray-600">
            This will run a full forensic audit (architecture, security, and candidate-invention analysis) as
            version 1 of this project. Nothing in the archive is ever executed.
          </p>
          {renderExcludeToggle()}
        </div>
      );
    }
    const hasRetained = Boolean((selectedProject as (Project & { retainedIntelligence?: unknown }) | null)?.retainedIntelligence);
    const rawGone = Boolean(projectSource?.rawDeletedAt);
    return (
      <div>
        <RadioGroup value={state.mode} onValueChange={(v) => setState((s) => ({ ...s, mode: v as AnalysisMode }))} className="space-y-3">
          <div className="flex items-start gap-2">
            <RadioGroupItem value="full_rebuild" id="mode-full" disabled={rawGone} className="mt-0.5" />
            <Label htmlFor="mode-full" className="font-normal">
              <span className="font-medium text-gray-900">Re-Audit</span> — full re-analysis from the raw archive.
              {rawGone && <span className="block text-xs text-amber-700 mt-0.5">Unavailable: the raw archive was deleted (ephemeral retention).</span>}
            </Label>
          </div>
          <div className="flex items-start gap-2">
            <RadioGroupItem value="re_evaluate" id="mode-reeval" disabled={!hasRetained} className="mt-0.5" />
            <Label htmlFor="mode-reeval" className="font-normal">
              <span className="font-medium text-gray-900">Re-Evaluate</span> — rerun analysis using previously
              retained intelligence, without needing the raw archive.
              {!hasRetained && <span className="block text-xs text-gray-500 mt-0.5">Unavailable: no retained intelligence from a prior run yet.</span>}
            </Label>
          </div>
          <div className="flex items-start gap-2">
            <RadioGroupItem value="changes_only" id="mode-changes" disabled={rawGone} className="mt-0.5" />
            <Label htmlFor="mode-changes" className="font-normal">
              <span className="font-medium text-gray-900">Analyze Changes Only</span> — skip re-running if the
              source hasn't changed since the last analysis.
            </Label>
          </div>
        </RadioGroup>
        {state.mode !== 're_evaluate' && renderExcludeToggle()}
      </div>
    );
  }

  function renderRunStep() {
    if (state.nonZipDone) {
      return (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-emerald-700">
            <CheckCircle2 className="h-5 w-5" />
            <span className="font-medium">File ingested</span>
          </div>
          <p className="text-sm text-gray-600">
            This file type doesn't go through a project audit — it's been stored in the Source Vault and is ready
            to reference from there.
          </p>
          <Button
            variant="outline"
            className="w-full"
            onClick={() => {
              navigate('/sources');
              close();
            }}
          >
            View in Source Vault
          </Button>
        </div>
      );
    }
    if (!state.runningProjectId) {
      return (
        <div className="space-y-4">
          {submitError && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <div>
                  <p>{submitError.message}</p>
                  {submitError.recoveryLabel && submitError.recovery && (
                    <Button size="sm" variant="outline" className="mt-2" onClick={submitError.recovery}>
                      {submitError.recoveryLabel}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
          <Button onClick={runPipeline} disabled={createProject.isPending || createSource.isPending || reaudit.isPending || reevaluate.isPending || analyzeChanges.isPending} className="w-full">
            {(createProject.isPending || createSource.isPending || reaudit.isPending || reevaluate.isPending || analyzeChanges.isPending) && (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            )}
            Start analysis
          </Button>
        </div>
      );
    }

    if (!finalProject) {
      return <p className="text-sm text-gray-400">Starting…</p>;
    }

    const totalBatches = finalProject.totalBatches ?? 0;
    const completedBatches = finalProject.completedBatches;
    const pct = totalBatches > 0 ? Math.round((completedBatches / totalBatches) * 100) : finalProject.status === 'running' ? 10 : 100;

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium text-gray-900">{finalProject.currentPhase ?? finalProject.status}</span>
          <Badge variant={statusTone(finalProject.status)}>{finalProject.status}</Badge>
        </div>
        <Progress value={pct} />
        <div className="grid grid-cols-2 gap-3 text-xs text-gray-600">
          <div>Batches: {completedBatches} / {totalBatches || '—'}</div>
          <div>Files discovered: {finalProject.fileCount ?? '—'}</div>
          <div>Warnings: {finalProject.warningCount}</div>
          <div>Failures: {finalProject.failureCount}</div>
          <div>Candidates found: {finalProject.candidateCount}</div>
          <div>Evidence linked: {finalProject.evidenceCount}</div>
        </div>
        {isTerminal && (
          <Button onClick={goNext} className="w-full">Continue to findings</Button>
        )}
      </div>
    );
  }

  function renderReviewStep() {
    if (!finalProject) return null;
    if (finalProject.status === 'failed') {
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-red-700">
            <XCircle className="h-5 w-5" />
            <span className="font-medium">Analysis failed</span>
          </div>
          <p className="text-sm text-gray-700">{finalProject.error ?? 'An unspecified error occurred.'}</p>
          {finalProject.rejectionReason && (
            <p className="text-sm text-amber-700">Reason: {finalProject.rejectionReason}</p>
          )}
        </div>
      );
    }
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-emerald-700">
          <CheckCircle2 className="h-5 w-5" />
          <span className="font-medium">
            {finalProject.status === 'completed_with_warnings' ? 'Completed with warnings' : 'Analysis complete'}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div><div className="text-gray-500">Files analyzed</div><div className="font-medium">{finalProject.fileCount ?? 0}</div></div>
          <div><div className="text-gray-500">Candidates found</div><div className="font-medium">{finalProject.candidateCount}</div></div>
          <div><div className="text-gray-500">Evidence linked</div><div className="font-medium">{finalProject.evidenceCount}</div></div>
          <div><div className="text-gray-500">Warnings / failures</div><div className="font-medium">{finalProject.warningCount} / {finalProject.failureCount}</div></div>
        </div>
        <Button
          variant="outline"
          className="w-full"
          onClick={() => {
            navigate(`/projects/${finalProject.id}`);
            close();
          }}
        >
          View full forensic report
        </Button>
      </div>
    );
  }

  function renderApproveExportStep() {
    return (
      <div className="space-y-3">
        <p className="text-sm text-gray-600">
          {finalProject?.candidateCount ? `${finalProject.candidateCount} candidate invention(s) are waiting for a decision.` : 'No candidates were extracted from this run to review.'}
        </p>
        <Button
          className="w-full"
          disabled={!finalProject?.candidateCount}
          onClick={() => {
            navigate('/candidates');
            close();
          }}
        >
          Approve findings in the Review Queue
        </Button>
        <Button
          variant="outline"
          className="w-full"
          onClick={() => {
            navigate('/exports');
            close();
          }}
        >
          Export a report
        </Button>
      </div>
    );
  }

  const stepContent = [renderSelectStep, renderPreviewStep, renderModeStep, renderRunStep, renderReviewStep, renderApproveExportStep, renderApproveExportStep];
  // Steps 5 (Approve) and 6 (Export) share one combined action screen.
  const showFooterNav = state.step < 3 || (state.step === 3 && Boolean(isTerminal));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{intentTitle(intent)}</DialogTitle>
          <DialogDescription>
            Step {Math.min(state.step + 1, STEP_LABELS.length)} of {STEP_LABELS.length}: {STEP_LABELS[Math.min(state.step, STEP_LABELS.length - 1)]}
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1">
          {STEP_LABELS.map((label, i) => (
            <div
              key={label}
              className={`h-1 flex-1 rounded-full ${i <= state.step ? 'bg-gray-900' : 'bg-gray-200'}`}
              title={label}
            />
          ))}
        </div>

        <div className="min-h-40">{stepContent[Math.min(state.step, stepContent.length - 1)]()}</div>

        {showFooterNav && (
          <DialogFooter>
            {state.step > 0 && (
              <Button variant="outline" onClick={goBack}>Back</Button>
            )}
            {state.step < 3 && (
              <Button onClick={goNext} disabled={!canProceedFromSelect && state.step === 0}>
                Next
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
