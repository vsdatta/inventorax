import { useParams, Link } from 'wouter';
import { useGetProject, useListCandidates } from '@workspace/api-client-react';
import type { Project, InventionCandidate } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatBytes, formatDate, statusTone } from '@/lib/format';
import { ArrowLeft } from 'lucide-react';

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

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const project = useGetProject<Project>(id ?? '', {
    query: { enabled: Boolean(id), queryKey: ['project', id] },
  });
  const candidates = useListCandidates<InventionCandidate[]>(
    { projectId: id },
    { query: { enabled: Boolean(id), queryKey: ['project-candidates', id] } },
  );

  if (project.isLoading) return <p className="text-gray-500">Loading…</p>;
  if (!project.data) return <p className="text-gray-500">Project not found.</p>;
  const p = project.data;

  const securityFindings = Array.isArray(p.securityFindings) ? p.securityFindings as Array<{ severity: string; file: string; description: string }> : [];
  const missingEvidence = Array.isArray(p.missingEvidence) ? p.missingEvidence as string[] : [];
  const duplicateMatches = Array.isArray(p.duplicateMatches) ? p.duplicateMatches as Array<{ candidateTitle: string; inventionId: string; similarity: number }> : [];

  return (
    <div className="space-y-6">
      <Link href="/projects" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900">
        <ArrowLeft className="h-4 w-4" /> Back to project audits
      </Link>

      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{p.name}</h1>
          <p className="mt-1 text-sm text-gray-500">
            {p.fileCount ?? 0} files · {formatBytes(p.totalSizeBytes)} · started {formatDate(p.createdAt)}
          </p>
        </div>
        <Badge variant={statusTone(p.status)}>{p.status}</Badge>
      </div>

      {p.error && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="pt-6 text-sm text-red-700">{p.error}</CardContent>
        </Card>
      )}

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
