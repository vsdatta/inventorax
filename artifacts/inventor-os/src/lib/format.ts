export function formatBytes(bytes?: number | null): string {
  if (!bytes && bytes !== 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function statusTone(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  const s = status.toUpperCase();
  if (['FAILED', 'REJECTED', 'REQUIRES_HUMAN_REVIEW'].includes(s)) return 'destructive';
  if (['VERIFIED', 'COMPLETED', 'SUCCEEDED', 'APPROVED', 'PROCESSED'].includes(s)) return 'default';
  if (
    [
      'PENDING',
      'PROCESSING',
      'RUNNING',
      'UNDER_REVIEW',
      'DECLARED_UNVERIFIED',
      'INVENTORY_SCAN',
      'CODE_ANALYSIS',
      'ARCHITECTURE_ANALYSIS',
    ].includes(s)
  )
    return 'secondary';
  if (s === 'ARCHIVED') return 'outline';
  return 'outline';
}

// Friendly labels for the source lifecycle phases so founders see "Code
// analysis" instead of a raw enum value like "code_analysis" or
// "HIGH_PRIORITY_EXTRACTION". Covers both the source.status values and the
// project.currentPhase values (which are coarser-grained on the source but
// finer-grained on the project record).
const LIFECYCLE_LABELS: Record<string, string> = {
  uploaded: 'Uploaded',
  inventory_scan: 'Inventory scan',
  code_analysis: 'Code analysis',
  architecture_analysis: 'Architecture analysis',
  processing: 'Processing',
  processed: 'Processed',
  archived: 'Archived',
  failed: 'Failed',
  ARCHIVE_INVENTORY: 'Inventory scan',
  FILE_CLASSIFICATION: 'Inventory scan',
  HIGH_PRIORITY_EXTRACTION: 'Code analysis',
  MECHANISM_EXTRACTION: 'Architecture analysis',
  INVENTION_COMPARISON: 'Architecture analysis',
  REPORT_GENERATION: 'Architecture analysis',
  CLEANUP: 'Architecture analysis',
  COMPLETE: 'Complete',
};

export function humanizeLifecycleStatus(status: string): string {
  return LIFECYCLE_LABELS[status] ?? status;
}

export function sourceTypeFromFilename(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    md: 'markdown',
    markdown: 'markdown',
    csv: 'csv',
    txt: 'txt',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    docx: 'docx',
    pdf: 'pdf',
    zip: 'zip',
    ts: 'code',
    tsx: 'code',
    js: 'code',
    jsx: 'code',
    py: 'code',
  };
  return map[ext] ?? 'other';
}

/**
 * A project audit is "sparse" when the project has no indexed files and no
 * derived evidence/candidates — the audit ran (or failed to run) but
 * produced nothing worth reporting. Mirrors the server-side check in
 * artifacts/api-server/src/lib/docxGenerators.ts (isProjectAuditSparse) so
 * every place that surfaces this warning agrees on the same threshold.
 */
export function isProjectAuditSparse(p: {
  fileCount?: number | null;
  evidenceCount?: number | null;
  candidateCount?: number | null;
  status?: string | null;
}): boolean {
  const hasData = (p.fileCount ?? 0) > 0 || (p.evidenceCount ?? 0) > 0 || (p.candidateCount ?? 0) > 0;
  return !hasData || p.status === 'failed';
}

export async function sha256Hex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
