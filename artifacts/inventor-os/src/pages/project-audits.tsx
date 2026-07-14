import { useRef, useState } from 'react';
import { Link } from 'wouter';
import {
  useListProjects,
  useCreateProject,
  useRequestUploadUrl,
  useCreateSource,
} from '@workspace/api-client-react';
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
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone, sha256Hex } from '@/lib/format';
import { Upload, Loader2 } from 'lucide-react';

export function ProjectAuditsPage() {
  const projects = useListProjects();
  const requestUploadUrl = useRequestUploadUrl();
  const createSource = useCreateSource();
  const createProject = useCreateProject();
  const [uploading, setUploading] = useState(false);
  const [projectName, setProjectName] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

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
        data: { sourceId: source.id, name: projectName || file.name.replace(/\.zip$/, '') },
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
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Project Forensic Audits</h1>
        <p className="mt-1 text-sm text-gray-500">
          Upload a project ZIP for static, read-only architecture and security analysis. Nothing is ever executed.
        </p>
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
                <TableHead>Started</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.data?.length ? (
                projects.data.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      <Link href={`/projects/${p.id}`} className="font-medium text-gray-900 underline underline-offset-2">
                        {p.name}
                      </Link>
                    </TableCell>
                    <TableCell><Badge variant={statusTone(p.status)}>{p.status}</Badge></TableCell>
                    <TableCell className="text-gray-500">{p.fileCount ?? '—'}</TableCell>
                    <TableCell className="text-gray-500">{formatDate(p.createdAt)}</TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-gray-400 py-10">
                    {projects.isLoading ? 'Loading…' : 'No project audits yet.'}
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
