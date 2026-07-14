import { useState } from 'react';
import { Link } from 'wouter';
import {
  useListInventionFamilies,
  useMergeInventionFamilies,
  useSplitInventionFromFamily,
} from '@workspace/api-client-react';
import type { Invention, InventionComparison, InventionFamilyItem } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { formatDate, statusTone } from '@/lib/format';
import { GitBranch, ChevronDown, ChevronRight, Users, Split } from 'lucide-react';

function familyLabel(family: InventionFamilyItem): string {
  const members = family.members as Invention[];
  if (members.length === 1) return members[0]?.title ?? family.familyId;
  return `Family of ${members.length} — incl. "${members[0]?.title ?? ''}"`;
}

/** Assigns `sourceFamilyId`'s group into `targetFamilyId`'s group via one merge call, then refetches. */
function AssignFamilyDialog({
  trigger,
  title,
  description,
  sourceFamilyId,
  candidateFamilies,
  onDone,
}: {
  trigger: React.ReactNode;
  title: string;
  description: string;
  sourceFamilyId: string;
  candidateFamilies: InventionFamilyItem[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>('');
  const merge = useMergeInventionFamilies();
  const { toast } = useToast();

  async function confirm() {
    if (!target) return;
    try {
      await merge.mutateAsync({ data: { sourceFamilyId, targetFamilyId: target } });
      toast({ title: 'Family updated' });
      setOpen(false);
      setTarget('');
      onDone();
    } catch (error) {
      toast({
        title: 'Could not update family',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div onClick={(e) => e.stopPropagation()}>
        <div onClick={() => setOpen(true)}>{trigger}</div>
      </div>
      <DialogContent onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger>
            <SelectValue placeholder="Choose a family…" />
          </SelectTrigger>
          <SelectContent>
            {candidateFamilies.map((f) => (
              <SelectItem key={f.familyId} value={f.familyId}>
                {familyLabel(f)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={confirm} disabled={!target || merge.isPending}>
            {merge.isPending ? 'Assigning…' : 'Assign'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Confirms and performs splitting one invention back out of its family into its own singleton family. */
function SplitConfirmDialog({
  invention,
  onDone,
}: {
  invention: Invention;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const split = useSplitInventionFromFamily();
  const { toast } = useToast();

  async function confirm() {
    try {
      await split.mutateAsync({ data: { inventionId: invention.id } });
      toast({ title: `"${invention.title}" split into its own family` });
      setOpen(false);
      onDone();
    } catch (error) {
      toast({
        title: 'Could not split invention out',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <div onClick={(e) => e.stopPropagation()}>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-1.5 text-gray-400 hover:text-gray-700"
          title="Split out into its own family"
          onClick={() => setOpen(true)}
        >
          <Split className="h-3.5 w-3.5" />
        </Button>
      </div>
      <DialogContent onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Split out of family?</DialogTitle>
          <DialogDescription>
            {`"${invention.title}" will be removed from this shared family and become its own singleton family. Other members are unaffected. You can always re-assign it to a family later.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={confirm} disabled={split.isPending}>
            {split.isPending ? 'Splitting…' : 'Split out'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ComparisonEdge({ comparison }: { comparison: InventionComparison }) {
  const tone =
    comparison.classification === 'EXACT_DUPLICATE' || comparison.classification === 'NEAR_DUPLICATE'
      ? 'text-red-600'
      : comparison.classification === 'VARIATION' || comparison.classification === 'IMPROVEMENT'
      ? 'text-amber-600'
      : 'text-gray-600';

  return (
    <div className={`text-xs ${tone} flex items-center gap-1.5 border rounded-md px-2 py-1 bg-white`}>
      <span className="font-mono">{comparison.inventionAId.slice(0, 8)}…</span>
      <span>↔</span>
      <span className="font-mono">{comparison.inventionBId.slice(0, 8)}…</span>
      <Badge variant="outline" className="text-xs">{comparison.classification}</Badge>
      {comparison.confidence && <span className="text-gray-400">({comparison.confidence})</span>}
    </div>
  );
}

function FamilyCard({ family, onChanged }: { family: InventionFamilyItem; onChanged: () => void }) {
  const [open, setOpen] = useState(family.members.length > 0);
  const members = family.members as Invention[];
  const isSingleton = members.length === 1;

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between cursor-pointer" onClick={() => setOpen((o) => !o)}>
          <CardTitle className="text-base flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-gray-400" />
            <span>
              {isSingleton
                ? members[0]?.title ?? family.familyId
                : `Family — ${members.length} inventions`}
            </span>
            {isSingleton && <Badge variant="outline" className="text-xs font-normal">singleton</Badge>}
          </CardTitle>
          {open ? <ChevronDown className="h-4 w-4 text-gray-400" /> : <ChevronRight className="h-4 w-4 text-gray-400" />}
        </div>
        {!isSingleton && (
          <p className="text-xs text-gray-500 mt-1">Family id: <code className="font-mono">{family.familyId}</code></p>
        )}
      </CardHeader>
      {open && (
        <CardContent className="space-y-3">
          <div className="space-y-1">
            {members.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between border-b border-gray-100 py-1.5 last:border-0">
                <div className="min-w-0">
                  <Link href={`/inventions/${inv.id}`} className="text-sm font-medium text-gray-900 hover:underline truncate block">
                    {inv.title}
                  </Link>
                  <span className="text-xs text-gray-400">{formatDate(inv.createdAt)}</span>
                </div>
                <div className="flex items-center gap-1.5 ml-3 shrink-0">
                  <Badge variant={statusTone(inv.status)}>{inv.status}</Badge>
                  {inv.patentLabel !== 'none' && (
                    <Badge variant="outline" className="text-xs">{inv.patentLabel}</Badge>
                  )}
                  {!isSingleton && !inv.lockedAt && (
                    <SplitConfirmDialog invention={inv} onDone={onChanged} />
                  )}
                </div>
              </div>
            ))}
          </div>

          {(family.internalComparisons as InventionComparison[]).length > 0 && (
            <div>
              <p className="text-xs font-medium text-gray-500 mb-1.5">Lineage edges within family:</p>
              <div className="flex flex-wrap gap-1.5">
                {(family.internalComparisons as InventionComparison[]).map((c) => (
                  <ComparisonEdge key={c.id} comparison={c} />
                ))}
              </div>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function MergeSuggestionButton({
  sourceFamilyId,
  targetFamilyId,
  onChanged,
}: {
  sourceFamilyId: string;
  targetFamilyId: string;
  onChanged: () => void;
}) {
  const merge = useMergeInventionFamilies();
  const { toast } = useToast();

  async function run() {
    try {
      await merge.mutateAsync({ data: { sourceFamilyId, targetFamilyId } });
      toast({ title: 'Families merged' });
      onChanged();
    } catch (error) {
      toast({
        title: 'Could not merge families',
        description: error instanceof Error ? error.message : undefined,
        variant: 'destructive',
      });
    }
  }

  return (
    <Button size="sm" variant="outline" className="gap-1.5" onClick={run} disabled={merge.isPending}>
      <Users className="h-3.5 w-3.5" /> {merge.isPending ? 'Merging…' : 'Merge into one family'}
    </Button>
  );
}

function SuggestedMergeSection({
  merges,
  familyKeyByInventionId,
  onChanged,
}: {
  merges: InventionComparison[];
  familyKeyByInventionId: Map<string, string>;
  onChanged: () => void;
}) {
  if (!merges.length) return null;
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">Cross-family merge suggestions ({merges.length})</h2>
        <p className="text-sm text-gray-500">
          These comparisons classify two inventions currently in different families as related.
          Merge them into one family to consolidate, or leave them separate if the distinction is intentional.
        </p>
      </div>
      <div className="space-y-2">
        {merges.map((m) => {
          const sourceFamilyId = familyKeyByInventionId.get(m.inventionAId);
          const targetFamilyId = familyKeyByInventionId.get(m.inventionBId);
          return (
            <div key={m.id} className="border rounded-md p-3 bg-amber-50 border-amber-200 space-y-2">
              <ComparisonEdge comparison={m} />
              {m.recommendedAction && (
                <p className="text-xs text-amber-700 mt-1">Recommended action: {m.recommendedAction}</p>
              )}
              {m.similarities?.length > 0 && (
                <p className="text-xs text-gray-600">Similarities: {m.similarities.slice(0, 3).join(' · ')}</p>
              )}
              {sourceFamilyId && targetFamilyId && (
                <MergeSuggestionButton
                  sourceFamilyId={sourceFamilyId}
                  targetFamilyId={targetFamilyId}
                  onChanged={onChanged}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function InventionFamiliesPage() {
  const families = useListInventionFamilies();
  const [search, setSearch] = useState('');

  if (families.isLoading) return <p className="text-gray-500">Loading families…</p>;
  if (!families.data) return <p className="text-gray-500">Unable to load invention families.</p>;

  const { families: familyList, suggestedMerges } = families.data;
  const filtered = (familyList as InventionFamilyItem[]).filter((f) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (f.members as Invention[]).some(
      (m) => m.title.toLowerCase().includes(q) || m.id.includes(q),
    );
  });

  const nonSingletons = filtered.filter((f) => (f.members as Invention[]).length > 1);
  const singletons = filtered.filter((f) => (f.members as Invention[]).length === 1);

  const familyKeyByInventionId = new Map<string, string>();
  for (const f of familyList as InventionFamilyItem[]) {
    for (const m of f.members as Invention[]) {
      familyKeyByInventionId.set(m.id, f.familyId);
    }
  }

  function refresh() {
    families.refetch();
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Invention Family Explorer</h1>
        <p className="mt-1 text-sm text-gray-500">
          Inventions grouped by familyId — assigned via founder review. Lineage edges come from grounded
          mechanism comparisons already recorded in Duplicate Intelligence. Cross-family signals that may
          warrant reassignment are surfaced separately at the bottom.
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Input
          className="max-w-xs"
          placeholder="Search by title or id…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="text-sm text-gray-500">
          {filtered.length} group{filtered.length !== 1 ? 's' : ''}
          {' '}({filtered.reduce((s, f) => s + (f.members as Invention[]).length, 0)} inventions)
        </span>
      </div>

      {nonSingletons.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-base font-semibold text-gray-700">Assigned families ({nonSingletons.length})</h2>
          {nonSingletons.map((f) => <FamilyCard key={f.familyId} family={f} onChanged={refresh} />)}
        </div>
      )}

      {singletons.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-base font-semibold text-gray-700">Unassigned inventions ({singletons.length})</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {singletons.map((f) => {
              const inv = (f.members as Invention[])[0];
              if (!inv) return null;
              const otherFamilies = (familyList as InventionFamilyItem[]).filter(
                (other) => other.familyId !== f.familyId,
              );
              return (
                <Card key={f.familyId} className="h-full">
                  <CardContent className="pt-4 pb-3 space-y-2">
                    <Link href={`/inventions/${inv.id}`} className="block hover:underline">
                      <p className="text-sm font-medium text-gray-900 truncate">{inv.title}</p>
                    </Link>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={statusTone(inv.status)}>{inv.status}</Badge>
                      {inv.patentLabel !== 'none' && (
                        <Badge variant="outline" className="text-xs">{inv.patentLabel}</Badge>
                      )}
                    </div>
                    {otherFamilies.length > 0 && (
                      <AssignFamilyDialog
                        trigger={
                          <Button variant="outline" size="sm" className="gap-1.5 w-full">
                            <Users className="h-3.5 w-3.5" /> Assign to family
                          </Button>
                        }
                        title="Assign to a family"
                        description={`Choose an existing family for "${inv.title}", or pick another unassigned invention to start a new shared family together.`}
                        sourceFamilyId={f.familyId}
                        candidateFamilies={otherFamilies}
                        onDone={refresh}
                      />
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      <SuggestedMergeSection
        merges={(suggestedMerges as InventionComparison[]) ?? []}
        familyKeyByInventionId={familyKeyByInventionId}
        onChanged={refresh}
      />

      {filtered.length === 0 && (
        <p className="text-sm text-gray-400">No inventions match your search.</p>
      )}
    </div>
  );
}
