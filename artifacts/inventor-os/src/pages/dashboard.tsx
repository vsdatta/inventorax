import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import {
  useListSources,
  useListProjects,
  useListCandidates,
  useListInventions,
  useGetReconciliation,
  useListResearchContributions,
  useListConflicts,
  useListResearchGaps,
  useListPublicationCandidates,
  useCreateProject,
  useAnalyzeProjectChanges,
  useReauditProject,
  useListNotifications,
  useMarkNotificationRead,
  useListJobRuns,
  useRetryJobRun,
  type NotificationItem,
} from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { AnalyzeWizard, type WizardIntent } from '@/components/analyze-wizard';
import { useToast } from '@/hooks/use-toast';
import { statusTone, formatDate } from '@/lib/format';
import { CloudCog, Upload, Search, RotateCcw, Sparkles, Loader2, AlertTriangle, RefreshCw } from 'lucide-react';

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

const QUICK_ACTIONS: { intent: WizardIntent; label: string; description: string; icon: typeof CloudCog }[] = [
  { intent: 'cloud', label: 'Connect Cloud Folder', description: 'Import files already shared with this app from Drive', icon: CloudCog },
  { intent: 'upload', label: 'Upload Files or Archive', description: 'Add a document, dataset, or ZIP archive', icon: Upload },
  { intent: 'analyze', label: 'Analyze Project or Repository', description: 'Run a forensic audit on an ingested ZIP', icon: Search },
  { intent: 'reaudit', label: 'Re-Audit Existing Source', description: 'Re-run, re-evaluate, or diff a prior analysis', icon: RotateCcw },
];

/**
 * Live operational status for the analysis pipeline — running audits with
 * phase/progress, and recently failed ones with the reason and a one-click
 * retry, so a founder can tell the system is (or isn't) working without
 * opening each project individually. There is no separate job queue today
 * (see projectAudit.ts) — an audit starts the moment its project row is
 * created — so "queued" isn't a real state to report; running + failed is
 * the honest picture of current activity.
 */
function AuditActivityPanel() {
  const { toast } = useToast();
  const reaudit = useReauditProject();
  const retryJobRun = useRetryJobRun();
  const failedJobRuns = useListJobRuns(
    { scope: 'mine' },
    { query: { queryKey: ['dashboard-job-runs'], refetchInterval: 10_000 } },
  );
  const projects = useListProjects({
    query: {
      queryKey: ['dashboard-projects'],
      refetchInterval: (query) =>
        query.state.data?.some((p: { status: string }) => p.status === 'running') ? 2000 : 10000,
    },
  });
  const queued = (projects.data ?? []).filter((p) => p.status === 'queued');
  const running = (projects.data ?? []).filter((p) => p.status === 'running');
  const recentlyFailed = (projects.data ?? [])
    .filter((p) => p.status === 'failed')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);

  if (queued.length === 0 && running.length === 0 && recentlyFailed.length === 0) return null;

  // Prefer retrying just the failed stage of that project's latest job run
  // (cheaper — reuses checkpointed batches); only fall back to a Full
  // Rebuild when the server says the failed run isn't checkpoint-compatible
  // (it failed too early to safely resume from).
  async function retry(projectId: string) {
    const latestFailedRun = (failedJobRuns.data ?? [])
      .filter((j) => j.projectId === projectId && j.status === 'FAILED')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];

    if (latestFailedRun) {
      try {
        await retryJobRun.mutateAsync({ id: latestFailedRun.id });
        toast({ title: 'Retrying failed stage' });
        projects.refetch();
        return;
      } catch (error) {
        const body = (error as { response?: { data?: { recommendation?: string } } })?.response?.data;
        if (body?.recommendation !== 'full_rebuild') {
          toast({
            title: 'Could not retry job',
            description: error instanceof Error ? error.message : 'Unknown error',
            variant: 'destructive',
          });
          return;
        }
        // Fall through to Full Rebuild below.
      }
    }

    try {
      await reaudit.mutateAsync({ id: projectId });
      toast({ title: 'Full rebuild started' });
      projects.refetch();
    } catch (error) {
      toast({
        title: 'Could not restart audit',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Audit activity</CardTitle>
        <div className="flex gap-2 text-xs text-gray-500">
          {queued.length > 0 && <span>{queued.length} queued</span>}
          {running.length > 0 && <span>{running.length} running</span>}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {running.map((p) => {
          const pct = p.totalBatches ? Math.round((p.completedBatches / p.totalBatches) * 100) : 10;
          return (
            <Link key={p.id} href={`/projects/${p.id}`}>
              <div className="cursor-pointer">
                <div className="flex items-center justify-between text-sm mb-1.5">
                  <span className="font-medium text-gray-900">{p.name}</span>
                  <span className="text-gray-500">{p.currentPhase ?? 'starting…'}</span>
                </div>
                <Progress value={pct} />
              </div>
            </Link>
          );
        })}
        {recentlyFailed.length > 0 && (
          <div className={running.length > 0 ? 'pt-2 border-t border-gray-100 space-y-2' : 'space-y-2'}>
            <div className="text-xs font-medium text-gray-500 uppercase tracking-wide">Recently failed</div>
            {recentlyFailed.map((p) => (
              <div key={p.id} className="flex items-start justify-between gap-3 text-sm">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <Link href={`/projects/${p.id}`} className="font-medium text-gray-900 hover:underline">
                      {p.name}
                    </Link>
                    <p className="text-xs text-gray-500 truncate">{p.error ?? 'Audit failed for an unknown reason'}</p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  disabled={reaudit.isPending || retryJobRun.isPending}
                  onClick={() => retry(p.id)}
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                  Retry
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const NOTIFICATION_LABEL: Record<NotificationItem['eventType'], string> = {
  ANALYSIS_COMPLETED: 'completed',
  ANALYSIS_COMPLETED_WITH_WARNINGS: 'completed with warnings',
  ANALYSIS_FAILED: 'failed',
  ANALYSIS_PAUSED: 'paused',
  ANALYSIS_CANCELLED: 'cancelled',
  FOUNDER_REVIEW_REQUIRED: 'completed — review required',
};

/**
 * Compact recent-completions feed for the dashboard, separate from the
 * full notification center dropdown — surfaces the last few Analyze
 * Everything outcomes inline so a founder doesn't have to open the bell
 * to see what just finished.
 */
function RecentCompletionsPanel() {
  const notifications = useListNotifications(
    { limit: 5 },
    { query: { queryKey: ['dashboard-recent-notifications'], refetchInterval: 15_000 } },
  );
  const markRead = useMarkNotificationRead();
  const items = notifications.data ?? [];
  if (items.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent completions</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {items.map((n) => (
          <Link
            key={n.id}
            href={n.projectId ? `/projects/${n.projectId}` : '/projects'}
            onClick={() => {
              if (!n.seenAt) markRead.mutate({ id: n.id });
            }}
          >
            <div className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <div className="min-w-0 flex items-center gap-2">
                {!n.seenAt && <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" />}
                <span className="font-medium text-gray-900 truncate">{n.payload?.projectName ?? 'Project'}</span>
                <span className="text-gray-500 truncate">{NOTIFICATION_LABEL[n.eventType]}</span>
              </div>
              <Badge variant={n.eventType === 'ANALYSIS_FAILED' ? 'destructive' : 'outline'} className="shrink-0">
                {formatDate(n.createdAt)}
              </Badge>
            </div>
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}

export function DashboardPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const sources = useListSources();
  const projects = useListProjects();
  const candidates = useListCandidates({ status: 'pending' });
  const inventions = useListInventions();
  const reconciliation = useGetReconciliation();
  const contributions = useListResearchContributions();
  const conflicts = useListConflicts();
  const gaps = useListResearchGaps();
  const publications = useListPublicationCandidates();
  const createProject = useCreateProject();
  const analyzeChanges = useAnalyzeProjectChanges();
  const [wizardIntent, setWizardIntent] = useState<WizardIntent | null>(null);
  const [isAnalyzingAll, setIsAnalyzingAll] = useState(false);

  const pendingReview = candidates.data?.length ?? 0;
  const verified = inventions.data?.filter((i) => i.status === 'VERIFIED').length ?? 0;
  const openConflicts = conflicts.data?.filter((c) => c.status === 'OPEN').length ?? 0;
  const openGaps = gaps.data?.filter((g) => g.status === 'open').length ?? 0;
  const readyPublications = publications.data?.filter((p) => p.approvalStatus === 'founder_approved').length ?? 0;

  async function analyzeEverything() {
    setIsAnalyzingAll(true);
    try {
      const allSources = sources.data ?? [];
      const allProjects = projects.data ?? [];
      const zipSourcesWithoutProject = allSources.filter(
        (s) => s.sourceType === 'zip' && !allProjects.some((p) => p.sourceId === s.id),
      );
      const staleProjects = allProjects.filter((p) => {
        const src = allSources.find((s) => s.id === p.sourceId);
        return (
          src &&
          !src.rawDeletedAt &&
          p.sourceHashAtAnalysis &&
          p.sourceHashAtAnalysis !== src.sha256 &&
          ['completed', 'completed_with_warnings', 'failed'].includes(p.status)
        );
      });

      if (zipSourcesWithoutProject.length === 0 && staleProjects.length === 0) {
        toast({ title: 'Nothing to analyze', description: 'Every ingested archive is already up to date.' });
        return;
      }

      for (const source of zipSourcesWithoutProject) {
        await createProject.mutateAsync({ data: { sourceId: source.id, name: source.filename.replace(/\.zip$/i, '') } });
      }
      for (const project of staleProjects) {
        await analyzeChanges.mutateAsync({ id: project.id });
      }
      toast({
        title: 'Analysis started',
        description: `Started ${zipSourcesWithoutProject.length + staleProjects.length} analysis run(s). Track progress below.`,
      });
      projects.refetch();
    } catch (error) {
      toast({
        title: 'Could not start "Analyze Everything"',
        description: error instanceof Error ? error.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setIsAnalyzingAll(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Analyze &amp; Build</h1>
          <p className="mt-1 text-sm text-gray-500">
            Bring in a source, run a forensic audit, and review findings — all from one place.
          </p>
        </div>
        <Button onClick={analyzeEverything} disabled={isAnalyzingAll || sources.isLoading || projects.isLoading}>
          {isAnalyzingAll ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Sparkles className="h-4 w-4 mr-2" />}
          Analyze Everything
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {QUICK_ACTIONS.map((action) => (
          <Card
            key={action.intent}
            className="cursor-pointer hover:border-gray-300 transition-colors"
            onClick={() => setWizardIntent(action.intent)}
          >
            <CardContent className="pt-6">
              <action.icon className="h-5 w-5 text-gray-700" />
              <div className="mt-3 text-sm font-semibold text-gray-900">{action.label}</div>
              <p className="mt-1 text-xs text-gray-500">{action.description}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <AuditActivityPanel />

      <RecentCompletionsPanel />

      {wizardIntent && (
        <AnalyzeWizard
          open={Boolean(wizardIntent)}
          intent={wizardIntent}
          onOpenChange={(open) => {
            if (!open) setWizardIntent(null);
          }}
          onCompleted={() => {
            sources.refetch();
            projects.refetch();
          }}
        />
      )}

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
