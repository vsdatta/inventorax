import { useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import {
  useListSources,
  useListProjects,
  useCreateSource,
  useRequestUploadUrl,
  useListDriveFiles,
  useImportDriveFile,
  usePreviewCloudLink,
  useImportCloudLink,
  useArchiveSource,
} from '@workspace/api-client-react';
import type {
  SourceInputSourceType,
  Source,
  CloudLinkPreview,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';
import {
  formatBytes,
  formatDate,
  statusTone,
  sourceTypeFromFilename,
  sha256Hex,
  humanizeLifecycleStatus,
} from '@/lib/format';
import { Upload, Loader2, HardDriveDownload, Link2, ShieldAlert, CheckCircle2, XCircle, Archive } from 'lucide-react';

const LINK_TYPE_LABEL: Record<string, string> = {
  drive_file: 'Google Drive file',
  drive_folder: 'Google Drive folder',
  github_repo: 'GitHub repository',
  replit_export: 'Replit project',
  unrecognized: 'Unrecognized link',
};

function CloudLinkPanel({ onImported }: { onImported: () => void }) {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<CloudLinkPreview | null>(null);
  const [approveEscalation, setApproveEscalation] = useState(false);
  const previewMutation = usePreviewCloudLink();
  const importMutation = useImportCloudLink();
  const { toast } = useToast();

  async function handlePreview() {
    if (!url.trim()) return;
    setApproveEscalation(false);
    try {
      const result = await previewMutation.mutateAsync({ data: { url } });
      setPreview(result);
    } catch (error) {
      setPreview(null);
      toast({
        title: 'Could not read link',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  async function handleImport() {
    try {
      const result = await importMutation.mutateAsync({
        data: { url, confirmScopeEscalation: approveEscalation },
      });
      toast({
        title: result.isDuplicate ? 'Already ingested' : 'Imported',
        description: result.message ?? result.source.filename,
      });
      setUrl('');
      setPreview(null);
      setApproveEscalation(false);
      onImported();
    } catch (error) {
      toast({
        title: 'Import failed',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  const scopeEscalation = preview?.scopeEscalation ?? null;
  const requiresEscalationApproval = Boolean(scopeEscalation) && !preview?.canImport;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Link2 className="h-4 w-4" /> Paste Cloud Folder Link
        </CardTitle>
        <p className="text-sm text-gray-500">
          Paste a Google Drive file/folder link, a GitHub repository URL, or a Replit project link.
          You'll see a preview before anything is imported.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex gap-2">
          <Input
            placeholder="https://github.com/owner/repo, https://drive.google.com/..., https://replit.com/@..."
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setPreview(null);
              setApproveEscalation(false);
            }}
          />
          <Button onClick={handlePreview} disabled={!url.trim() || previewMutation.isPending} variant="outline">
            {previewMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Preview'}
          </Button>
        </div>

        {preview && (
          <div className="rounded-md border border-gray-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {preview.recognized ? (
                  <CheckCircle2 className="h-4 w-4 text-green-600" />
                ) : (
                  <XCircle className="h-4 w-4 text-red-500" />
                )}
                <span className="font-medium text-sm text-gray-900">
                  {LINK_TYPE_LABEL[preview.linkType] ?? preview.linkType}
                </span>
              </div>
              {preview.github && (
                <Badge variant="outline">{preview.github.private ? 'private' : 'public'}</Badge>
              )}
            </div>

            {preview.guidance && <p className="text-sm text-gray-600">{preview.guidance}</p>}

            {preview.alreadyIngested && (
              <p className="text-sm text-amber-700">
                Already ingested as "{preview.alreadyIngested.filename}". Importing again will be treated as an update.
              </p>
            )}

            {preview.dryRun && (
              <div className="text-sm text-gray-700 space-y-1">
                <p>
                  <span className="font-medium">{preview.dryRun.itemCount ?? 0}</span> item(s) accessible
                  {preview.dryRun.totalSizeBytes != null && (
                    <> &middot; {formatBytes(preview.dryRun.totalSizeBytes)} estimated</>
                  )}
                </p>
                {(preview.dryRun.accessibleItems?.length ?? 0) > 0 && (
                  <ul className="max-h-32 overflow-y-auto rounded bg-gray-50 p-2 font-mono text-xs text-gray-500 space-y-0.5">
                    {preview.dryRun.accessibleItems!.slice(0, 20).map((item, i) => (
                      <li key={i}>{item.name}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {scopeEscalation && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2">
                <div className="flex items-center gap-2 text-amber-800 font-medium text-sm">
                  <ShieldAlert className="h-4 w-4" /> Broader Drive permission required
                </div>
                <dl className="text-xs text-amber-900 space-y-1">
                  <div><dt className="inline font-medium">Current permission: </dt><dd className="inline">{scopeEscalation.currentPermission}</dd></div>
                  <div><dt className="inline font-medium">Required permission: </dt><dd className="inline">{scopeEscalation.requiredPermission}</dd></div>
                  <div><dt className="inline font-medium">Why: </dt><dd className="inline">{scopeEscalation.reason}</dd></div>
                  <div><dt className="inline font-medium">Impact: </dt><dd className="inline">{scopeEscalation.impact}</dd></div>
                  <div><dt className="inline font-medium">Privacy: </dt><dd className="inline">{scopeEscalation.privacyImplications}</dd></div>
                  <div><dt className="inline font-medium">Revoke anytime: </dt><dd className="inline">{scopeEscalation.revokeInstructions}</dd></div>
                </dl>
                <label className="flex items-center gap-2 text-xs text-amber-900 pt-1">
                  <Checkbox checked={approveEscalation} onCheckedChange={(v) => setApproveEscalation(Boolean(v))} />
                  I understand the impact and privacy implications above.
                </label>
                <p className="text-xs text-amber-700">
                  Note: this app cannot request the new Google OAuth scope automatically — approval only lets
                  it use whatever is already visible under the current permission, which is nothing for this folder.
                </p>
              </div>
            )}

            <div className="flex justify-end">
              <Button
                onClick={handleImport}
                disabled={
                  importMutation.isPending ||
                  (!preview.canImport && !(scopeEscalation && approveEscalation))
                }
              >
                {importMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                Import
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

type LifecycleFilter =
  | 'all'
  | 'analyzed'
  | 'never_analyzed'
  | 'failed'
  | 'changed'
  | 'retained'
  | 'ephemeral'
  | 'raw_deleted'
  | 'archived';

function sourceLifecycleTags(source: Source, latestProjectHash: string | undefined | null): LifecycleFilter[] {
  const tags: LifecycleFilter[] = [];
  if (source.status === 'failed') tags.push('failed');
  if (source.status === 'archived') tags.push('archived');
  if (source.lastAnalyzedAt) tags.push('analyzed');
  else tags.push('never_analyzed');
  if (source.retentionMode === 'retained') tags.push('retained');
  else tags.push('ephemeral');
  if (source.rawDeletedAt) tags.push('raw_deleted');
  if (latestProjectHash && latestProjectHash !== source.sha256) tags.push('changed');
  return tags;
}

// Priority order for the single "display status" badge: a manual archive or
// a hard failure always wins, then raw-deletion/change-drift overlays (which
// can co-occur with any pipeline stage), then the source's own status.
function displayStatus(source: Source, latestProjectHash: string | undefined | null): {
  label: string;
  tone: ReturnType<typeof statusTone>;
} {
  if (source.status === 'failed') return { label: 'Failed', tone: 'destructive' };
  if (source.status === 'archived') return { label: 'Archived', tone: 'outline' };
  if (source.rawDeletedAt) return { label: 'Raw archive deleted', tone: 'outline' };
  if (latestProjectHash && latestProjectHash !== source.sha256) {
    return { label: 'Changed — re-audit recommended', tone: 'secondary' };
  }
  return { label: humanizeLifecycleStatus(source.status), tone: statusTone(source.status) };
}

function DriveImportPanel({ onImported }: { onImported: () => void }) {
  const driveFiles = useListDriveFiles();
  const importFile = useImportDriveFile();
  const { toast } = useToast();

  async function handleImport(fileId: string, name: string) {
    try {
      await importFile.mutateAsync({ data: { fileId } });
      toast({ title: 'Imported from Drive', description: name });
      onImported();
      driveFiles.refetch();
    } catch (error) {
      toast({
        title: 'Drive import failed',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <HardDriveDownload className="h-4 w-4" /> Google Drive
        </CardTitle>
        <p className="text-sm text-gray-500">
          Only files you've explicitly opened or shared with this app are listed —
          the connection uses a scoped grant, not a recursive scan of your whole Drive.
        </p>
      </CardHeader>
      <CardContent className="space-y-2">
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
        {driveFiles.data?.map((f) => (
          <div key={f.id} className="flex items-center justify-between rounded-md border border-gray-100 px-3 py-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-gray-900">{f.name}</div>
              <div className="text-xs text-gray-500">{f.mimeType}</div>
            </div>
            {f.alreadyImported ? (
              <Badge variant="secondary">Imported</Badge>
            ) : (
              <Button size="sm" variant="outline" onClick={() => handleImport(f.id, f.name)} disabled={importFile.isPending}>
                Import
              </Button>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function SourceVaultPage() {
  const sources = useListSources();
  const projects = useListProjects();
  const requestUploadUrl = useRequestUploadUrl();
  const createSource = useCreateSource();
  const archiveSource = useArchiveSource();
  const [uploading, setUploading] = useState(false);
  const [filter, setFilter] = useState<LifecycleFilter>('all');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const latestHashBySourceId = useMemo(() => {
    const latestByCreatedAt = new Map<string, { createdAt: string; hash: string | null | undefined }>();
    for (const p of projects.data ?? []) {
      const existing = latestByCreatedAt.get(p.sourceId);
      if (!existing || p.createdAt > existing.createdAt) {
        latestByCreatedAt.set(p.sourceId, { createdAt: p.createdAt, hash: p.sourceHashAtAnalysis });
      }
    }
    const map = new Map<string, string | null | undefined>();
    for (const [sourceId, v] of latestByCreatedAt) map.set(sourceId, v.hash);
    return map;
  }, [projects.data]);

  const filteredSources = useMemo(() => {
    const all = sources.data ?? [];
    if (filter === 'all') return all;
    return all.filter((s) => sourceLifecycleTags(s, latestHashBySourceId.get(s.id)).includes(filter));
  }, [sources.data, filter, latestHashBySourceId]);

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(files)) {
        const { uploadURL, objectPath } = await requestUploadUrl.mutateAsync({
          data: { name: file.name, size: file.size, contentType: file.type || 'application/octet-stream' },
        });
        const putResponse = await fetch(uploadURL, {
          method: 'PUT',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (!putResponse.ok) {
          throw new Error(`Upload failed for ${file.name}`);
        }
        const sha256 = await sha256Hex(file);
        await createSource.mutateAsync({
          data: {
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
            sha256,
            objectPath,
            sourceType: sourceTypeFromFilename(file.name) as SourceInputSourceType,
          },
        });
      }
      await sources.refetch();
      toast({ title: 'Upload complete', description: `${files.length} file(s) ingested.` });
    } catch (error) {
      toast({
        title: 'Upload failed',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleArchive(source: Source) {
    try {
      await archiveSource.mutateAsync({ id: source.id });
      toast({ title: 'Archived', description: `${source.filename} was archived.` });
      sources.refetch();
    } catch (error) {
      toast({
        title: 'Archive failed',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Source Vault</h1>
          <p className="mt-1 text-sm text-gray-500">
            Every ingested file — the canonical evidence root for the entire system.
          </p>
        </div>
        <div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => handleFiles(e.target.files)}
          />
          <Button onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            {uploading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Upload className="h-4 w-4 mr-2" />}
            Upload files
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <span className="text-sm font-medium text-gray-700">Filter</span>
        <Select value={filter} onValueChange={(v) => setFilter(v as LifecycleFilter)}>
          <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All sources</SelectItem>
            <SelectItem value="analyzed">Analyzed</SelectItem>
            <SelectItem value="never_analyzed">Never analyzed</SelectItem>
            <SelectItem value="changed">Changed since last analysis</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
            <SelectItem value="retained">Retained</SelectItem>
            <SelectItem value="ephemeral">Ephemeral</SelectItem>
            <SelectItem value="raw_deleted">Raw deleted</SelectItem>
            <SelectItem value="archived">Archived</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-xs text-gray-400">{filteredSources.length} of {sources.data?.length ?? 0}</span>
      </div>

      <Card>
        <CardContent className="p-0">
          <TooltipProvider>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Filename</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Retention</TableHead>
                  <TableHead>Raw archive</TableHead>
                  <TableHead>Hash</TableHead>
                  <TableHead>Last analyzed</TableHead>
                  <TableHead>Ingested</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredSources.length ? (
                  filteredSources.map((s) => {
                    const latestHash = latestHashBySourceId.get(s.id);
                    const changed = latestHash && latestHash !== s.sha256;
                    const display = displayStatus(s, latestHash);
                    const canArchive = s.status !== 'archived';
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium text-gray-900">{s.filename}</TableCell>
                        <TableCell className="text-gray-500">{s.sourceType}</TableCell>
                        <TableCell className="text-gray-500">{formatBytes(s.sizeBytes)}</TableCell>
                        <TableCell>
                          <Badge variant={display.tone}>{display.label}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={s.retentionMode === 'retained' ? 'secondary' : 'outline'}>{s.retentionMode}</Badge>
                        </TableCell>
                        <TableCell className="text-gray-500 text-xs">
                          {s.rawDeletedAt ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="cursor-default underline decoration-dotted">
                                  Deleted {formatDate(s.rawDeletedAt)}
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>
                                <p className="text-xs font-medium">Deletion receipt</p>
                                {(() => {
                                  const receipt = s.rawDeletionReceipt as
                                    | { sha256?: string; deletedAt?: string; reason?: string }
                                    | null
                                    | undefined;
                                  return (
                                    <div className="mt-1 space-y-0.5 text-xs">
                                      <p className="font-mono">{receipt?.sha256 ?? s.sha256}</p>
                                      <p>Deleted: {formatDate(receipt?.deletedAt ?? s.rawDeletedAt)}</p>
                                      {receipt?.reason && <p>Reason: {receipt.reason}</p>}
                                    </div>
                                  );
                                })()}
                              </TooltipContent>
                            </Tooltip>
                          ) : (
                            'Present'
                          )}
                        </TableCell>
                        <TableCell>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="font-mono text-xs text-gray-500 cursor-default">
                                {s.sha256.slice(0, 8)}
                                {changed && <span className="ml-1 text-amber-600">•changed</span>}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p className="font-mono text-xs">{s.sha256}</p>
                              {changed && <p className="text-xs mt-1">Differs from the hash used in the last analysis.</p>}
                            </TooltipContent>
                          </Tooltip>
                        </TableCell>
                        <TableCell className="text-gray-500">{formatDate(s.lastAnalyzedAt)}</TableCell>
                        <TableCell className="text-gray-500">{formatDate(s.createdAt)}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!canArchive || archiveSource.isPending}
                            onClick={() => handleArchive(s)}
                            title="Archive this source"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={10} className="text-center text-gray-400 py-10">
                      {sources.isLoading ? 'Loading…' : 'No sources match this filter.'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TooltipProvider>
        </CardContent>
      </Card>

      <CloudLinkPanel onImported={() => sources.refetch()} />

      <DriveImportPanel onImported={() => sources.refetch()} />
    </div>
  );
}
