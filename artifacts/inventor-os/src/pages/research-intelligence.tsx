import { useState } from 'react';
import {
  useListTimelineEvents,
  useListResearchContributions,
  useListEvidenceAssessments,
  useListConflicts,
  useScanForConflicts,
  useResolveConflict,
  useListInventionComparisons,
  useCompareInventions,
  useListResearchGaps,
  useScanForResearchGaps,
  useListResearchDecisions,
  useListCitations,
} from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone } from '@/lib/format';
import { ContributionRevisionsDialog, RevisionsTriggerButton } from '@/components/revisions-dialog';

function TimelineTab() {
  const events = useListTimelineEvents();
  const sorted = [...(events.data ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Certainty</TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Related</TableHead>
              <TableHead>Notes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.length ? sorted.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="text-sm text-gray-700">{formatDate(e.date)}</TableCell>
                <TableCell><Badge variant="outline">{e.dateCertainty}</Badge></TableCell>
                <TableCell className="text-sm text-gray-700">{e.eventType}</TableCell>
                <TableCell className="text-xs text-gray-500">{e.relatedEntityType ? `${e.relatedEntityType}:${e.relatedEntityId}` : '—'}</TableCell>
                <TableCell className="text-xs text-gray-500">{e.notes ?? '—'}</TableCell>
              </TableRow>
            )) : (
              <TableRow><TableCell colSpan={5} className="text-center text-gray-400 py-10">
                {events.isLoading ? 'Loading…' : 'No timeline events yet — they are recorded automatically as founder decisions and imports happen.'}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ContributionsTab() {
  const contributions = useListResearchContributions();
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Title</TableHead>
              <TableHead>Review status</TableHead>
              <TableHead>Maturity</TableHead>
              <TableHead>Publication readiness</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {contributions.data?.length ? contributions.data.map((c) => (
              <TableRow key={c.id}>
                <TableCell className="text-sm text-gray-900 font-medium">{c.title}</TableCell>
                <TableCell><Badge variant={statusTone(c.reviewStatus)}>{c.reviewStatus}</Badge></TableCell>
                <TableCell className="text-sm text-gray-500">{c.maturityScore ?? '—'}</TableCell>
                <TableCell className="text-sm text-gray-500">{c.publicationReadiness ?? '—'}</TableCell>
                <TableCell>
                  <ContributionRevisionsDialog contributionId={c.id} trigger={<RevisionsTriggerButton />} />
                </TableCell>
              </TableRow>
            )) : (
              <TableRow><TableCell colSpan={5} className="text-center text-gray-400 py-10">
                {contributions.isLoading ? 'Loading…' : 'No research contributions recorded yet.'}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function EvidenceQualityTab() {
  const assessments = useListEvidenceAssessments();
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Entity</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Overall score</TableHead>
              <TableHead>Confidence</TableHead>
              <TableHead>Explanation</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {assessments.data?.length ? assessments.data.map((a) => (
              <TableRow key={a.id}>
                <TableCell className="text-xs text-gray-500">{a.entityType}:{a.entityId}</TableCell>
                <TableCell><Badge variant={statusTone(a.status)}>{a.status}</Badge></TableCell>
                <TableCell className="text-sm text-gray-700">{a.overallScore}</TableCell>
                <TableCell className="text-sm text-gray-500">{a.confidence}</TableCell>
                <TableCell className="text-xs text-gray-500 max-w-sm truncate" title={a.explanation}>{a.explanation}</TableCell>
              </TableRow>
            )) : (
              <TableRow><TableCell colSpan={5} className="text-center text-gray-400 py-10">
                {assessments.isLoading ? 'Loading…' : 'No evidence assessments yet. Score an invention or contribution from its detail page.'}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function ConflictsTab() {
  const conflicts = useListConflicts();
  const scan = useScanForConflicts();
  const resolve = useResolveConflict();
  const { toast } = useToast();

  async function runScan() {
    try {
      const result = await scan.mutateAsync();
      toast({ title: `Scan complete: ${result.createdCount} conflict(s) found` });
      conflicts.refetch();
    } catch (error) {
      toast({ title: 'Scan failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  async function resolveOne(id: string, status: 'RESOLVED' | 'ACCEPTED_VARIATION' | 'SOURCE_ERROR' | 'CANONICAL_OVERRIDE') {
    try {
      await resolve.mutateAsync({ id, data: { status } });
      conflicts.refetch();
    } catch (error) {
      toast({
        title: 'Resolve failed',
        description: error instanceof Error ? error.message : 'Only FOUNDER may resolve a conflict',
        variant: 'destructive',
      });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={runScan} disabled={scan.isPending} variant="outline">Run conflict scan</Button>
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Description</TableHead>
                <TableHead>Severity</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {conflicts.data?.length ? conflicts.data.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="text-sm text-gray-700 max-w-md">{c.description}</TableCell>
                  <TableCell><Badge variant="outline">{c.severity}</Badge></TableCell>
                  <TableCell><Badge variant={statusTone(c.status)}>{c.status}</Badge></TableCell>
                  <TableCell>
                    {c.status === 'OPEN' && (
                      <div className="flex gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => resolveOne(c.id, 'RESOLVED')}>Resolved</Button>
                        <Button size="sm" variant="outline" onClick={() => resolveOne(c.id, 'ACCEPTED_VARIATION')}>Variation</Button>
                        <Button size="sm" variant="outline" onClick={() => resolveOne(c.id, 'SOURCE_ERROR')}>Source error</Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={4} className="text-center text-gray-400 py-10">
                  {conflicts.isLoading ? 'Loading…' : 'No conflicts. Run a scan to detect disagreements between sources.'}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function DuplicateIntelligenceTab() {
  const comparisons = useListInventionComparisons();
  const compare = useCompareInventions();
  const { toast } = useToast();
  const [a, setA] = useState('');
  const [b, setB] = useState('');

  async function run() {
    if (!a.trim() || !b.trim()) return;
    try {
      await compare.mutateAsync({ data: { inventionAId: a.trim(), inventionBId: b.trim() } });
      setA(''); setB('');
      comparisons.refetch();
    } catch (error) {
      toast({ title: 'Comparison failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="pt-6 flex flex-wrap items-end gap-2">
          <Input className="w-56" placeholder="Invention A id" value={a} onChange={(e) => setA(e.target.value)} />
          <Input className="w-56" placeholder="Invention B id" value={b} onChange={(e) => setB(e.target.value)} />
          <Button onClick={run} disabled={compare.isPending}>Compare mechanism & architecture</Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>A</TableHead>
                <TableHead>B</TableHead>
                <TableHead>Classification</TableHead>
                <TableHead>Recommended action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {comparisons.data?.length ? comparisons.data.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="text-xs text-gray-500">{c.inventionAId}</TableCell>
                  <TableCell className="text-xs text-gray-500">{c.inventionBId}</TableCell>
                  <TableCell><Badge variant="outline">{c.classification}</Badge></TableCell>
                  <TableCell className="text-xs text-gray-500 max-w-sm">{c.recommendedAction}</TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={4} className="text-center text-gray-400 py-10">
                  {comparisons.isLoading ? 'Loading…' : 'No comparisons yet.'}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function ResearchGapsTab() {
  const gaps = useListResearchGaps();
  const scan = useScanForResearchGaps();
  const { toast } = useToast();

  async function runScan() {
    try {
      const result = await scan.mutateAsync();
      toast({ title: `Scan complete: ${result.createdCount} gap(s) found` });
      gaps.refetch();
    } catch (error) {
      toast({ title: 'Scan failed', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={runScan} disabled={scan.isPending} variant="outline">Run gap scan</Button>
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Severity</TableHead>
                <TableHead>Explanation</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {gaps.data?.length ? gaps.data.map((g) => (
                <TableRow key={g.id}>
                  <TableCell><Badge variant="outline">{g.gapCategory}</Badge></TableCell>
                  <TableCell className="text-sm text-gray-500">{g.severity}</TableCell>
                  <TableCell className="text-sm text-gray-700 max-w-md">{g.explanation}</TableCell>
                  <TableCell><Badge variant={statusTone(g.status)}>{g.status}</Badge></TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={4} className="text-center text-gray-400 py-10">
                  {gaps.isLoading ? 'Loading…' : 'No gaps recorded. Run a scan against the current registry.'}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function MemoryTab() {
  const decisions = useListResearchDecisions();
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Entity</TableHead>
              <TableHead>Rationale</TableHead>
              <TableHead>Reversible</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {decisions.data?.length ? decisions.data.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="text-sm text-gray-500">{formatDate(d.createdAt)}</TableCell>
                <TableCell className="text-xs text-gray-500">{d.entityType}:{d.entityId}</TableCell>
                <TableCell className="text-sm text-gray-700 max-w-md">{d.rationale}</TableCell>
                <TableCell className="text-sm text-gray-500">{d.reversible}</TableCell>
              </TableRow>
            )) : (
              <TableRow><TableCell colSpan={4} className="text-center text-gray-400 py-10">
                {decisions.isLoading ? 'Loading…' : 'No founder decisions logged yet.'}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function CitationsTab() {
  const citations = useListCitations();
  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Label</TableHead>
              <TableHead>Locator type</TableHead>
              <TableHead>Validation</TableHead>
              <TableHead>Extracted</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {citations.data?.length ? citations.data.map((c) => (
              <TableRow key={c.id}>
                <TableCell className="text-sm text-gray-700">{c.label}</TableCell>
                <TableCell><Badge variant="outline">{c.locatorType}</Badge></TableCell>
                <TableCell className="text-sm text-gray-500">{c.validationStatus}</TableCell>
                <TableCell className="text-sm text-gray-500">{formatDate(c.extractionDate)}</TableCell>
              </TableRow>
            )) : (
              <TableRow><TableCell colSpan={4} className="text-center text-gray-400 py-10">
                {citations.isLoading ? 'Loading…' : 'No citations recorded yet.'}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export function ResearchIntelligencePage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Research Intelligence</h1>
        <p className="mt-1 text-sm text-gray-500">
          Timeline, Research DNA contributions, evidence quality, source conflicts, duplicate
          intelligence, research gaps, decision memory, and citations — all grounded in the
          same database and evidence excerpts as the rest of the registry.
        </p>
      </div>
      <Tabs defaultValue="timeline">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
          <TabsTrigger value="contributions">Contributions</TabsTrigger>
          <TabsTrigger value="evidence">Evidence Quality</TabsTrigger>
          <TabsTrigger value="conflicts">Conflicts</TabsTrigger>
          <TabsTrigger value="duplicates">Duplicate Intelligence</TabsTrigger>
          <TabsTrigger value="gaps">Research Gaps</TabsTrigger>
          <TabsTrigger value="memory">Decision Memory</TabsTrigger>
          <TabsTrigger value="citations">Citations</TabsTrigger>
        </TabsList>
        <TabsContent value="timeline"><TimelineTab /></TabsContent>
        <TabsContent value="contributions"><ContributionsTab /></TabsContent>
        <TabsContent value="evidence"><EvidenceQualityTab /></TabsContent>
        <TabsContent value="conflicts"><ConflictsTab /></TabsContent>
        <TabsContent value="duplicates"><DuplicateIntelligenceTab /></TabsContent>
        <TabsContent value="gaps"><ResearchGapsTab /></TabsContent>
        <TabsContent value="memory"><MemoryTab /></TabsContent>
        <TabsContent value="citations"><CitationsTab /></TabsContent>
      </Tabs>
    </div>
  );
}
