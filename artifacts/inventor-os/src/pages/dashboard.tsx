import { Link } from 'wouter';
import {
  useListSources,
  useListCandidates,
  useListInventions,
  useGetReconciliation,
  useListResearchContributions,
  useListConflicts,
  useListResearchGaps,
  useListPublicationCandidates,
} from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

function StatCard({
  label,
  value,
  href,
  loading,
}: {
  label: string;
  value: number | string;
  href: string;
  loading: boolean;
}) {
  return (
    <Link href={href}>
      <Card className="hover:border-gray-300 transition-colors cursor-pointer">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-gray-500">{label}</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? <Skeleton className="h-8 w-16" /> : (
            <div className="text-3xl font-semibold text-gray-900">{value}</div>
          )}
        </CardContent>
      </Card>
    </Link>
  );
}

export function DashboardPage() {
  const sources = useListSources();
  const candidates = useListCandidates({ status: 'pending' });
  const inventions = useListInventions();
  const reconciliation = useGetReconciliation();
  const contributions = useListResearchContributions();
  const conflicts = useListConflicts();
  const gaps = useListResearchGaps();
  const publications = useListPublicationCandidates();

  const pendingReview = candidates.data?.length ?? 0;
  const verified = inventions.data?.filter((i) => i.status === 'VERIFIED').length ?? 0;
  const openConflicts = conflicts.data?.filter((c) => c.status === 'OPEN').length ?? 0;
  const openGaps = gaps.data?.filter((g) => g.status === 'open').length ?? 0;
  const readyPublications = publications.data?.filter((p) => p.approvalStatus === 'founder_approved').length ?? 0;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Executive Dashboard</h1>
        <p className="mt-1 text-sm text-gray-500">
          A single source of truth for the complete body of inventive work.
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Sources ingested" value={sources.data?.length ?? 0} href="/sources" loading={sources.isLoading} />
        <StatCard label="Pending review" value={pendingReview} href="/candidates" loading={candidates.isLoading} />
        <StatCard label="Registered inventions" value={inventions.data?.length ?? 0} href="/inventions" loading={inventions.isLoading} />
        <StatCard label="Verified" value={verified} href="/inventions" loading={inventions.isLoading} />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          label="Research contributions"
          value={contributions.data?.length ?? 0}
          href="/research-intelligence"
          loading={contributions.isLoading}
        />
        <StatCard
          label="Open source conflicts"
          value={openConflicts}
          href="/research-intelligence"
          loading={conflicts.isLoading}
        />
        <StatCard
          label="Open research gaps"
          value={openGaps}
          href="/research-intelligence"
          loading={gaps.isLoading}
        />
        <StatCard
          label="Publications ready"
          value={readyPublications}
          href="/publication-planner"
          loading={publications.isLoading}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Reconciliation against declared body of work</CardTitle>
        </CardHeader>
        <CardContent>
          {reconciliation.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : reconciliation.data ? (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-6 text-sm">
                <div>
                  <div className="text-gray-500">Declared total</div>
                  <div className="text-xl font-semibold text-gray-900">{reconciliation.data.declaredTotal}</div>
                </div>
                <div>
                  <div className="text-gray-500">Verified</div>
                  <div className="text-xl font-semibold text-gray-900">{reconciliation.data.verifiedTotal}</div>
                </div>
                <div>
                  <div className="text-gray-500">Requires human review</div>
                  <div className="text-xl font-semibold text-red-600">{reconciliation.data.requiresHumanReviewTotal}</div>
                </div>
              </div>
              {reconciliation.data.discrepancies.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-gray-100">
                  {reconciliation.data.discrepancies.slice(0, 5).map((d, i) => (
                    <div key={i} className="flex items-start gap-2 text-sm">
                      <Badge variant={d.severity === 'critical' ? 'destructive' : 'secondary'}>
                        {d.severity}
                      </Badge>
                      <span className="text-gray-700">{d.description}</span>
                    </div>
                  ))}
                  <Link href="/reconciliation" className="text-sm font-medium text-gray-900 underline underline-offset-2">
                    View full reconciliation report
                  </Link>
                </div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
