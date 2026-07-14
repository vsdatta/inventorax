import { useState } from 'react';
import { useListEntityLinks, useCreateEntityLink, useDeleteEntityLink } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { formatDate } from '@/lib/format';
import { Trash2, Share2 } from 'lucide-react';

const ENTITY_TYPES: string[] = [
  'PROJECT', 'REPOSITORY', 'FILE', 'CLASS', 'FUNCTION', 'MECHANISM',
  'INVENTION', 'CANDIDATE', 'RESEARCH_DOMAIN', 'RESEARCH_THEME', 'RESEARCH_PROBLEM',
  'RESEARCH_QUESTION', 'RESEARCH_CONTRIBUTION', 'BOOK_PLAN', 'DISSERTATION_PLAN',
  'PATENT_FAMILY', 'PUBLICATION_CANDIDATE', 'COMMERCIAL_PRODUCT', 'SOURCE', 'EVIDENCE_ITEM',
  'CITATION', 'TIMELINE_EVENT',
  // legacy Phase 2 lowercase types kept for backward compatibility with older rows
  'project', 'repository', 'file', 'class', 'function', 'mechanism',
  'invention', 'candidate', 'research_contribution', 'book',
  'patent_family', 'publication', 'dissertation_chapter', 'commercial_product', 'source',
];

const RELATIONS: string[] = [
  'IMPLEMENTS', 'DERIVED_FROM', 'EVIDENCES', 'CITES', 'BUILDS_ON', 'CONTRADICTS',
  'REFINES', 'GENERALIZES', 'PARALLELS', 'PART_OF', 'SUPERSEDES', 'DUPLICATES',
  'CONTRIBUTES_TO', 'VALIDATES', 'INVALIDATES', 'ADDRESSES_GAP', 'PUBLISHED_IN',
  'CHAPTER_OF', 'RELATED_TO',
  // legacy Phase 2 lowercase relations kept for backward compatibility
  'contains', 'implements', 'derived_from', 'evidences', 'cites',
  'part_of', 'supersedes', 'duplicates', 'related_to',
];

export function KnowledgeGraphPage() {
  const links = useListEntityLinks();
  const createLink = useCreateEntityLink();
  const deleteLink = useDeleteEntityLink();
  const { toast } = useToast();

  const [sourceType, setSourceType] = useState<string>('INVENTION');
  const [sourceId, setSourceId] = useState('');
  const [relation, setRelation] = useState<string>('RELATED_TO');
  const [targetType, setTargetType] = useState<string>('SOURCE');
  const [targetId, setTargetId] = useState('');

  async function addLink() {
    if (!sourceId.trim() || !targetId.trim()) {
      toast({ title: 'Source and target ids are required', variant: 'destructive' });
      return;
    }
    try {
      await createLink.mutateAsync({
        data: { sourceType, sourceId: sourceId.trim(), relation, targetType, targetId: targetId.trim() },
      });
      setSourceId('');
      setTargetId('');
      links.refetch();
      toast({ title: 'Edge created' });
    } catch (error) {
      toast({ title: 'Failed to create edge', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  async function removeLink(id: string) {
    try {
      await deleteLink.mutateAsync({ id });
      links.refetch();
    } catch (error) {
      toast({ title: 'Failed to delete edge', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Knowledge Graph</h1>
        <p className="mt-1 text-sm text-gray-500">
          Connect projects, repositories, files, mechanisms, inventions, research, books,
          patent families, publications, dissertation chapters, and commercial products.
          Every id below is the id of an existing record (e.g. an invention or source id).
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Share2 className="h-4 w-4" /> Add edge</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label className="text-xs text-gray-500">Source type</label>
            <Select value={sourceType} onValueChange={(v) => setSourceType(v)}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>{ENTITY_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-gray-500">Source id</label>
            <Input className="w-40" value={sourceId} onChange={(e) => setSourceId(e.target.value)} placeholder="inv_..." />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-gray-500">Relation</label>
            <Select value={relation} onValueChange={(v) => setRelation(v)}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>{RELATIONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-gray-500">Target type</label>
            <Select value={targetType} onValueChange={(v) => setTargetType(v)}>
              <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
              <SelectContent>{ENTITY_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-gray-500">Target id</label>
            <Input className="w-40" value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder="src_..." />
          </div>
          <Button onClick={addLink} disabled={createLink.isPending}>Add edge</Button>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Source</TableHead>
                <TableHead>Relation</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Created</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {links.data?.length ? (
                links.data.map((l) => (
                  <TableRow key={l.id}>
                    <TableCell className="text-sm text-gray-700">{l.sourceType}:{l.sourceId}</TableCell>
                    <TableCell className="text-sm text-gray-500">{l.relation}</TableCell>
                    <TableCell className="text-sm text-gray-700">{l.targetType}:{l.targetId}</TableCell>
                    <TableCell className="text-sm text-gray-500">{formatDate(l.createdAt)}</TableCell>
                    <TableCell>
                      <Button size="icon" variant="ghost" onClick={() => removeLink(l.id)}>
                        <Trash2 className="h-4 w-4 text-gray-400" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-gray-400 py-10">
                    {links.isLoading ? 'Loading…' : 'No edges yet. Add one above.'}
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
