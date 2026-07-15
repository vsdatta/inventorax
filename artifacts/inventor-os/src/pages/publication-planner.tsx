import { useState } from 'react';
import {
  useListPublicationCandidates,
  useUpdatePublicationCandidate,
  useListDissertationPlans,
  useCreateDissertationPlan,
  useListBookPlans,
  useCreateBookPlan,
} from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { statusTone } from '@/lib/format';
import { PublicationRevisionsDialog, RevisionsTriggerButton } from '@/components/revisions-dialog';

function PublicationsTab() {
  const pubs = useListPublicationCandidates();
  const update = useUpdatePublicationCandidate();
  const { toast } = useToast();

  async function approve(id: string) {
    try {
      await update.mutateAsync({ id, data: { approvalStatus: 'founder_approved' } });
      pubs.refetch();
    } catch (error) {
      toast({
        title: 'Approval failed',
        description: error instanceof Error ? error.message : 'Only FOUNDER may approve',
        variant: 'destructive',
      });
    }
  }

  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Working title</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Readiness</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Missing work</TableHead>
              <TableHead />
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {pubs.data?.length ? pubs.data.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="text-sm text-gray-900 font-medium">{p.workingTitle}</TableCell>
                <TableCell className="text-sm text-gray-500">{p.publicationType}</TableCell>
                <TableCell className="text-sm text-gray-500">{p.readinessScore ?? '—'}</TableCell>
                <TableCell><Badge variant={statusTone(p.approvalStatus)}>{p.approvalStatus}</Badge></TableCell>
                <TableCell className="text-xs text-gray-500 max-w-sm truncate" title={p.missingWork ?? undefined}>{p.missingWork ?? '—'}</TableCell>
                <TableCell>
                  {p.approvalStatus !== 'founder_approved' && (
                    <Button size="sm" variant="outline" onClick={() => approve(p.id)}>Founder approve</Button>
                  )}
                </TableCell>
                <TableCell>
                  <PublicationRevisionsDialog candidateId={p.id} trigger={<RevisionsTriggerButton />} />
                </TableCell>
              </TableRow>
            )) : (
              <TableRow><TableCell colSpan={7} className="text-center text-gray-400 py-10">
                {pubs.isLoading ? 'Loading…' : 'No publication candidates yet — create one from an approved research contribution.'}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function DissertationTab() {
  const plans = useListDissertationPlans();
  const create = useCreateDissertationPlan();
  const { toast } = useToast();
  const [title, setTitle] = useState('');

  async function add() {
    if (!title.trim()) return;
    try {
      await create.mutateAsync({ data: { title: title.trim(), chapters: [] } });
      setTitle('');
      plans.refetch();
    } catch (error) {
      toast({ title: 'Failed to create plan', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="pt-6 flex flex-wrap items-end gap-2">
          <Input className="w-72" placeholder="Dissertation title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Button onClick={add} disabled={create.isPending}>New plan</Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Chapters planned</TableHead>
                <TableHead>Overall readiness</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plans.data?.length ? plans.data.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="text-sm text-gray-900 font-medium">{p.title}</TableCell>
                  <TableCell className="text-sm text-gray-500">{Array.isArray(p.chapters) ? p.chapters.length : 0}</TableCell>
                  <TableCell><Badge variant={statusTone(p.overallReadiness)}>{p.overallReadiness}</Badge></TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={3} className="text-center text-gray-400 py-10">
                  {plans.isLoading ? 'Loading…' : 'No dissertation plans yet.'}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <p className="text-xs text-gray-500">
        Chapters are stored as a single structured map on the plan (edited as a unit) rather
        than one row per chapter — a deliberate simplification for this phase.
      </p>
    </div>
  );
}

function BookTab() {
  const plans = useListBookPlans();
  const create = useCreateBookPlan();
  const { toast } = useToast();
  const [title, setTitle] = useState('');
  const [thesis, setThesis] = useState('');

  async function add() {
    if (!title.trim() || !thesis.trim()) return;
    try {
      await create.mutateAsync({ data: { title: title.trim(), thesis: thesis.trim(), chapters: [] } });
      setTitle(''); setThesis('');
      plans.refetch();
    } catch (error) {
      toast({ title: 'Failed to create plan', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="pt-6 space-y-2">
          <Input placeholder="Book title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <Textarea placeholder="Central thesis" value={thesis} onChange={(e) => setThesis(e.target.value)} rows={2} />
          <Button onClick={add} disabled={create.isPending}>New plan</Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Thesis</TableHead>
                <TableHead>Chapters planned</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {plans.data?.length ? plans.data.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="text-sm text-gray-900 font-medium">{p.title}</TableCell>
                  <TableCell className="text-xs text-gray-500 max-w-sm truncate">{p.thesis}</TableCell>
                  <TableCell className="text-sm text-gray-500">{Array.isArray(p.chapters) ? p.chapters.length : 0}</TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={3} className="text-center text-gray-400 py-10">
                  {plans.isLoading ? 'Loading…' : 'No book plans yet.'}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

export function PublicationPlannerPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Publication Planner</h1>
        <p className="mt-1 text-sm text-gray-500">
          Plan papers, dissertation chapters, and book chapters from founder-approved research
          contributions. Nothing here is submitted anywhere — these are internal planning
          artifacts that always require founder sign-off before use.
        </p>
      </div>
      <Tabs defaultValue="publications">
        <TabsList>
          <TabsTrigger value="publications">Publications</TabsTrigger>
          <TabsTrigger value="dissertation">Dissertation</TabsTrigger>
          <TabsTrigger value="book">Book</TabsTrigger>
        </TabsList>
        <TabsContent value="publications"><PublicationsTab /></TabsContent>
        <TabsContent value="dissertation"><DissertationTab /></TabsContent>
        <TabsContent value="book"><BookTab /></TabsContent>
      </Tabs>
    </div>
  );
}
