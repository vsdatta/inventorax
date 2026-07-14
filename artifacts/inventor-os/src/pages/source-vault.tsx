import { useRef, useState } from 'react';
import {
  useListSources,
  useCreateSource,
  useRequestUploadUrl,
} from '@workspace/api-client-react';
import type { SourceInputSourceType } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { formatBytes, formatDate, statusTone, sourceTypeFromFilename, sha256Hex } from '@/lib/format';
import { Upload, Loader2 } from 'lucide-react';

export function SourceVaultPage() {
  const sources = useListSources();
  const requestUploadUrl = useRequestUploadUrl();
  const createSource = useCreateSource();
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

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

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Filename</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Size</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Ingested</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sources.data?.length ? (
                sources.data.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-medium text-gray-900">{s.filename}</TableCell>
                    <TableCell className="text-gray-500">{s.sourceType}</TableCell>
                    <TableCell className="text-gray-500">{formatBytes(s.sizeBytes)}</TableCell>
                    <TableCell>
                      <Badge variant={statusTone(s.status)}>{s.status}</Badge>
                    </TableCell>
                    <TableCell className="text-gray-500">{formatDate(s.createdAt)}</TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-gray-400 py-10">
                    {sources.isLoading ? 'Loading…' : 'No sources yet. Upload your first file above.'}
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
