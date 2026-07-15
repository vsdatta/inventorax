import { useState } from 'react';
import {
  useListExports,
  useCreateExport,
  useGenerateDocxExport,
  useListInventions,
  useListProjects,
  useListEvidence,
  useGetDocxReportCounts,
  useGetDocxScopeOptions,
} from '@workspace/api-client-react';
import type { ExportInputExportType, ExportInputScope, DocxExportInputReportType } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone, isProjectAuditSparse } from '@/lib/format';
import { AlertTriangle } from 'lucide-react';

const DOCX_REPORT_TYPES: { value: DocxExportInputReportType; label: string }[] = [
  { value: 'invention_disclosure', label: 'Invention disclosure' },
  { value: 'forensic_report', label: 'Project forensic report' },
  { value: 'contribution_report', label: 'Research contribution report' },
  { value: 'evidence_report', label: 'Evidence report' },
  { value: 'timeline_report', label: 'Research timeline report' },
  { value: 'conflict_report', label: 'Source conflict report' },
  { value: 'publication_plan', label: 'Publication plan' },
  { value: 'dissertation_plan', label: 'Dissertation plan' },
  { value: 'revision_inbox_summary', label: 'Revision inbox summary' },
  { value: 'pending_contribution_revisions', label: 'Pending contribution revisions' },
  { value: 'pending_publication_revisions', label: 'Pending publication revisions' },
  { value: 'contradiction_review', label: 'Contradiction review' },
  { value: 'weakened_evidence_report', label: 'Weakened evidence report' },
  { value: 'revision_decision_audit', label: 'Revision decision audit' },
];

export function ExportsPage() {
  const exportsList = useListExports();
  const inventions = useListInventions();
  const projects = useListProjects();
  const docxReportCountsQuery = useGetDocxReportCounts();
  const createExport = useCreateExport();
  const generateDocx = useGenerateDocxExport();
  const { toast } = useToast();
  const [exportType, setExportType] = useState<ExportInputExportType>('csv');
  const [scope, setScope] = useState<ExportInputScope>('invention_registry');
  const [scopeId, setScopeId] = useState<string>('');
  const [docxReportType, setDocxReportType] = useState<DocxExportInputReportType>('invention_disclosure');
  const [docxScopeId, setDocxScopeId] = useState<string>('');
  const selectedProject = projects.data?.find((p) => p.id === scopeId);

  const DOCX_SCOPABLE_TYPES: DocxExportInputReportType[] = [
    'invention_disclosure',
    'evidence_report',
    'publication_plan',
    'dissertation_plan',
  ];
  const docxScopeLabels: Record<string, string> = {
    invention_disclosure: 'Invention',
    evidence_report: 'Invention',
    publication_plan: 'Publication candidate',
    dissertation_plan: 'Dissertation plan',
  };
  const isDocxScopable = DOCX_SCOPABLE_TYPES.includes(docxReportType);
  const isForensicReportScopable = docxReportType === 'forensic_report';
  const selectedForensicProject = isForensicReportScopable
    ? projects.data?.find((p) => p.id === docxScopeId)
    : undefined;
  const forensicProjectIsSparse = !!selectedForensicProject && isProjectAuditSparse(selectedForensicProject);

  // Lightweight id/label/isEmpty picker options, fetched only for the
  // currently selected DOCX report type — never the full invention,
  // publication-candidate, or dissertation-plan lists up front.
  const docxScopeOptionsQuery = useGetDocxScopeOptions(docxReportType, {
    query: { enabled: isDocxScopable, queryKey: ['docx-scope-options', docxReportType] },
  });
  const docxScopeOptionsForType = isDocxScopable ? (docxScopeOptionsQuery.data ?? []) : [];
  const selectedDocxScopeOption = docxScopeOptionsForType.find((o) => o.id === docxScopeId);

  // Evidence for the CSV evidence-bundle scope is only fetched (server-side
  // filtered by invention) once a specific invention is picked; "all
  // inventions" emptiness reuses the already-fetched report counts instead
  // of downloading every evidence item.
  const scopedEvidenceForCsv = useListEvidence(
    { inventionId: scopeId },
    { query: { enabled: scope === 'evidence_bundle' && !!scopeId, queryKey: ['evidence-for-csv-scope', scopeId] } },
  );

  const docxReportCounts: Record<DocxExportInputReportType, { count: number; loading: boolean }> = {
    invention_disclosure: { count: docxReportCountsQuery.data?.invention_disclosure ?? 0, loading: docxReportCountsQuery.isLoading },
    forensic_report: { count: docxReportCountsQuery.data?.forensic_report ?? 0, loading: docxReportCountsQuery.isLoading },
    contribution_report: { count: docxReportCountsQuery.data?.contribution_report ?? 0, loading: docxReportCountsQuery.isLoading },
    evidence_report: { count: docxReportCountsQuery.data?.evidence_report ?? 0, loading: docxReportCountsQuery.isLoading },
    timeline_report: { count: docxReportCountsQuery.data?.timeline_report ?? 0, loading: docxReportCountsQuery.isLoading },
    conflict_report: { count: docxReportCountsQuery.data?.conflict_report ?? 0, loading: docxReportCountsQuery.isLoading },
    publication_plan: { count: docxReportCountsQuery.data?.publication_plan ?? 0, loading: docxReportCountsQuery.isLoading },
    dissertation_plan: { count: docxReportCountsQuery.data?.dissertation_plan ?? 0, loading: docxReportCountsQuery.isLoading },
    revision_inbox_summary: { count: docxReportCountsQuery.data?.revision_inbox_summary ?? 0, loading: docxReportCountsQuery.isLoading },
    pending_contribution_revisions: { count: docxReportCountsQuery.data?.pending_contribution_revisions ?? 0, loading: docxReportCountsQuery.isLoading },
    pending_publication_revisions: { count: docxReportCountsQuery.data?.pending_publication_revisions ?? 0, loading: docxReportCountsQuery.isLoading },
    contradiction_review: { count: docxReportCountsQuery.data?.contradiction_review ?? 0, loading: docxReportCountsQuery.isLoading },
    weakened_evidence_report: { count: docxReportCountsQuery.data?.weakened_evidence_report ?? 0, loading: docxReportCountsQuery.isLoading },
    revision_decision_audit: { count: docxReportCountsQuery.data?.revision_decision_audit ?? 0, loading: docxReportCountsQuery.isLoading },
  };
  const selectedDocxReportCount = docxReportCounts[docxReportType];
  const selectedDocxReportIsEmpty = !selectedDocxReportCount.loading && selectedDocxReportCount.count === 0;

  const docxScopedSectionEmptyMessages: Partial<Record<DocxExportInputReportType, string>> = {
    invention_disclosure:
      'This invention has no recorded evidence. The report will still be generated, but its evidence section will be empty.',
    evidence_report: 'This invention has no recorded evidence. The report will still be generated, but it will be empty.',
    dissertation_plan:
      'This dissertation plan has no chapters recorded yet. The report will still be generated, but its chapter table will be empty.',
    publication_plan:
      'This publication candidate has no abstract draft or missing-work notes yet. The report will still be generated, but it will contain little beyond basic metadata.',
  };

  const docxScopedSectionIsEmpty =
    isDocxScopable && !!docxScopeId && !docxScopeOptionsQuery.isLoading && (selectedDocxScopeOption?.isEmpty ?? false);

  const inventionRegistryIsEmpty = !inventions.isLoading && (inventions.data?.length ?? 0) === 0;
  const evidenceBundleIsEmpty = scopeId
    ? !scopedEvidenceForCsv.isLoading && (scopedEvidenceForCsv.data?.length ?? 0) === 0
    : !docxReportCountsQuery.isLoading && (docxReportCountsQuery.data?.evidence_report ?? 0) === 0;

  function handleScopeChange(v: ExportInputScope) {
    setScope(v);
    setScopeId('');
  }

  async function generate() {
    if (scope === 'project_audit' && !scopeId) {
      toast({ title: 'Select a project', description: 'Project audit exports require a project.', variant: 'destructive' });
      return;
    }
    try {
      const result = await createExport.mutateAsync({
        data: {
          exportType,
          scope,
          ...(scope === 'evidence_bundle' && scopeId ? { scopeId } : {}),
          ...(scope === 'project_audit' && scopeId ? { scopeId } : {}),
        },
      });
      if (result.status === 'failed') {
        toast({ title: 'Export failed', description: result.error ?? undefined, variant: 'destructive' });
      } else if (result.note) {
        toast({ title: 'Export ready — but nearly empty', description: result.note, variant: 'destructive' });
      } else {
        toast({ title: 'Export ready' });
      }
      exportsList.refetch();
    } catch (error) {
      toast({ title: 'Export failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  function handleDocxReportTypeChange(v: DocxExportInputReportType) {
    setDocxReportType(v);
    setDocxScopeId('');
  }

  async function generateDocxReport() {
    try {
      const result = await generateDocx.mutateAsync({
        data: {
          reportType: docxReportType,
          ...((isDocxScopable || isForensicReportScopable) && docxScopeId ? { scopeId: docxScopeId } : {}),
        },
      });
      if (result.status === 'failed') {
        toast({ title: 'DOCX export failed', description: result.error ?? undefined, variant: 'destructive' });
      } else if (result.note) {
        toast({ title: 'DOCX report ready — but has no data', description: result.note, variant: 'destructive' });
      } else {
        toast({ title: 'DOCX report ready' });
      }
      exportsList.refetch();
    } catch (error) {
      toast({ title: 'DOCX export failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Exports</h1>
        <p className="mt-1 text-sm text-gray-500">
          Generate real CSV, JSON, Markdown, or DOCX exports of the registry, project audits, and the
          8 research intelligence report types below.
        </p>
      </div>

      <Card>
        <CardContent className="pt-6 flex flex-wrap items-end gap-3">
          <div>
            <label className="text-sm font-medium text-gray-700">Scope</label>
            <Select value={scope} onValueChange={(v) => handleScopeChange(v as ExportInputScope)}>
              <SelectTrigger className="mt-1 w-56"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="invention_registry">Invention registry</SelectItem>
                <SelectItem value="project_audit">Project audit</SelectItem>
                <SelectItem value="evidence_bundle">Evidence bundle</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {scope === 'project_audit' && (
            <div>
              <label className="text-sm font-medium text-gray-700">Project</label>
              <Select value={scopeId} onValueChange={(v) => setScopeId(v)}>
                <SelectTrigger className="mt-1 w-64"><SelectValue placeholder="Select a project" /></SelectTrigger>
                <SelectContent>
                  {projects.data?.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <span className="flex items-center gap-2">
                        <span>{p.name}</span>
                        <Badge variant={statusTone(p.status)} className="text-[10px]">{p.status}</Badge>
                        {isProjectAuditSparse(p) && (
                          <span title="This project has little to no analyzed data">
                            <AlertTriangle className="h-3 w-3 text-amber-500" />
                          </span>
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {scope === 'evidence_bundle' && (
            <div>
              <label className="text-sm font-medium text-gray-700">Invention (optional)</label>
              <Select value={scopeId || '__all__'} onValueChange={(v) => setScopeId(v === '__all__' ? '' : v)}>
                <SelectTrigger className="mt-1 w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All inventions</SelectItem>
                  {inventions.data?.map((inv) => (
                    <SelectItem key={inv.id} value={inv.id}>{inv.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <label className="text-sm font-medium text-gray-700">Format</label>
            <Select value={exportType} onValueChange={(v) => setExportType(v as ExportInputExportType)}>
              <SelectTrigger className="mt-1 w-36"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="csv">CSV</SelectItem>
                <SelectItem value="json">JSON</SelectItem>
                <SelectItem value="md">Markdown</SelectItem>
                <SelectItem value="docx">DOCX</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            onClick={generate}
            disabled={createExport.isPending || (scope === 'project_audit' && !scopeId)}
          >
            Generate export
          </Button>
          {scope === 'project_audit' && selectedProject && isProjectAuditSparse(selectedProject) && (
            <p className="w-full flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              &ldquo;{selectedProject.name}&rdquo; has little to no analyzed data (status: {selectedProject.status}). The export will
              still be generated, but it may be nearly empty.
            </p>
          )}
          {scope === 'invention_registry' && inventionRegistryIsEmpty && (
            <p className="w-full flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              There are no inventions recorded yet. The export will still be generated, but it will be empty.
            </p>
          )}
          {scope === 'evidence_bundle' && evidenceBundleIsEmpty && (
            <p className="w-full flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {scopeId
                ? 'This invention has no recorded evidence. The export will still be generated, but it will be empty.'
                : 'There is no evidence recorded yet. The export will still be generated, but it will be empty.'}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6 flex flex-wrap items-end gap-3">
          <div>
            <label className="text-sm font-medium text-gray-700">DOCX report</label>
            <Select value={docxReportType} onValueChange={(v) => handleDocxReportTypeChange(v as DocxExportInputReportType)}>
              <SelectTrigger className="mt-1 w-72"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DOCX_REPORT_TYPES.map((t) => {
                  const c = docxReportCounts[t.value];
                  return (
                    <SelectItem key={t.value} value={t.value}>
                      <span className="flex items-center gap-2">
                        <span>{t.label}</span>
                        {!c.loading && (
                          <Badge variant={c.count === 0 ? 'destructive' : 'secondary'} className="text-[10px]">
                            {c.count === 0 ? 'no data' : `${c.count}`}
                          </Badge>
                        )}
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>
          {isDocxScopable && (
            <div>
              <label className="text-sm font-medium text-gray-700">{docxScopeLabels[docxReportType]} (optional)</label>
              <Select value={docxScopeId || '__all__'} onValueChange={(v) => setDocxScopeId(v === '__all__' ? '' : v)}>
                <SelectTrigger className="mt-1 w-64"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All</SelectItem>
                  {docxScopeOptionsForType.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {isForensicReportScopable && (
            <div>
              <label className="text-sm font-medium text-gray-700">Project (optional)</label>
              <Select value={docxScopeId || '__all__'} onValueChange={(v) => setDocxScopeId(v === '__all__' ? '' : v)}>
                <SelectTrigger className="mt-1 w-64"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All projects</SelectItem>
                  {projects.data?.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      <span className="flex items-center gap-2">
                        <span>{p.name}</span>
                        <Badge variant={statusTone(p.status)} className="text-[10px]">{p.status}</Badge>
                        {isProjectAuditSparse(p) && (
                          <span title="This project has little to no analyzed data">
                            <AlertTriangle className="h-3 w-3 text-amber-500" />
                          </span>
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <Button onClick={generateDocxReport} disabled={generateDocx.isPending}>Generate DOCX</Button>
          <p className="w-full text-xs text-gray-500">
            Each DOCX report is generated live from current data — nothing here is a static template.
          </p>
          {selectedDocxReportIsEmpty && (
            <p className="w-full flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              This report type currently has no underlying data. The DOCX will still be generated, but it will contain
              only a heading and an empty-state notice.
            </p>
          )}
          {!selectedDocxReportIsEmpty && docxScopedSectionIsEmpty && (
            <p className="w-full flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {docxScopedSectionEmptyMessages[docxReportType]}
            </p>
          )}
          {!selectedDocxReportIsEmpty && isForensicReportScopable && forensicProjectIsSparse && selectedForensicProject && (
            <p className="w-full flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              &ldquo;{selectedForensicProject.name}&rdquo; has little to no analyzed data (status: {selectedForensicProject.status}).
              The report will still be generated, but it may be nearly empty.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Scope</TableHead>
                <TableHead>Format</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>File</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exportsList.data?.length ? (
                exportsList.data.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="text-gray-700">
                      <span className="flex items-center gap-1.5">
                        {e.scope}
                        {e.note && (
                          <span title={e.note}>
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                          </span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="uppercase text-gray-500">{e.exportType}</TableCell>
                    <TableCell><Badge variant={statusTone(e.status)}>{e.status}</Badge></TableCell>
                    <TableCell className="text-gray-500">{formatDate(e.createdAt)}</TableCell>
                    <TableCell>
                      {e.objectPath ? (
                        <div className="space-y-1">
                          <a
                            href={`${import.meta.env.BASE_URL.replace(/\/$/, '')}api/storage/objects${e.objectPath.replace('/objects', '')}`}
                            className="text-gray-900 underline underline-offset-2 text-sm"
                            target="_blank"
                            rel="noreferrer"
                          >
                            Download
                          </a>
                          {e.note && <p className="text-xs text-amber-700">{e.note}</p>}
                        </div>
                      ) : e.error ? (
                        <span className="text-xs text-red-600">{e.error}</span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-gray-400 py-10">
                    {exportsList.isLoading ? 'Loading…' : 'No exports generated yet.'}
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
