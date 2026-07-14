import { useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import {
  useListSources,
  useListProjects,
  useCreateSource,
  useRequestUploadUrl,
  useListDriveFiles,
  useImportDriveFile,
} from '@workspace/api-client-react';
import type { SourceInputSourceType, Source } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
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
import { formatBytes, formatDate, statusTone, sourceTypeFromFilename, sha256Hex } from '@/lib/format';
import { Upload, Loader2, HardDriveDownload } from 'lucide-react';

type LifecycleFilter = 'all' | 'analyzed' | 'never_analyzed' | 'failed' | 'changed' | 'retained' | 'ephemeral' | 'raw_deleted';

function sourceLifecycleTags(source: Source, latestProjectHash: string | undefined | null): LifecycleFilter[] {
  const tags: LifecycleFilter[] = [];
  if (source.status === 'failed') tags.push('failed');
  if (source.lastAnalyzedAt) tags.push('analyzed');
  else tags.push('never_analyzed');
  if (source.retentionMode === 'retained') tags.push('retained');
  else tags.push('ephemeral');
  if (source.rawDeletedAt) tags.push('raw_deleted');
  if (latestProjectHash && latestProjectHash !== source.sha256) tags.push('changed');
  return tags;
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
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredSources.length ? (
                  filteredSources.map((s) => {
                    const latestHash = latestHashBySourceId.get(s.id);
                    const changed = latestHash && latestHash !== s.sha256;
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium text-gray-900">{s.filename}</TableCell>
                        <TableCell className="text-gray-500">{s.sourceType}</TableCell>
                        <TableCell className="text-gray-500">{formatBytes(s.sizeBytes)}</TableCell>
                        <TableCell>
                          <Badge variant={statusTone(s.status)}>{s.status}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={s.retentionMode === 'retained' ? 'secondary' : 'outline'}>{s.retentionMode}</Badge>
                        </TableCell>
                        <TableCell className="text-gray-500 text-xs">
                          {s.rawDeletedAt ? `Deleted ${formatDate(s.rawDeletedAt)}` : 'Present'}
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
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center text-gray-400 py-10">
                      {sources.isLoading ? 'Loading…' : 'No sources match this filter.'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TooltipProvider>
        </CardContent>
      </Card>

      <DriveImportPanel onImported={() => sources.refetch()} />
    </div>
  );
}
