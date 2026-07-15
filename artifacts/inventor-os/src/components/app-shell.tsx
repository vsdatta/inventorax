import type { ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { useUser, useClerk } from '@clerk/react';
import {
  LayoutDashboard,
  FolderArchive,
  FileSearch2,
  ListChecks,
  BookMarked,
  Scale,
  ScrollText,
  DownloadCloud,
  Share2,
  LogOut,
  Microscope,
  GraduationCap,
  Users,
  CloudCog,
  GitBranch,
  ShieldCheck,
  PieChart,
  Inbox,
  ListTodo,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useGetRevisionInboxSummary } from '@workspace/api-client-react';
import { NotificationCenter } from '@/components/notification-center';

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

const NAV_ITEMS = [
  { href: '/', label: 'Analyze & Build', icon: LayoutDashboard },
  { href: '/sources', label: 'Source Vault', icon: FolderArchive },
  { href: '/projects', label: 'Project Audits', icon: FileSearch2 },
  { href: '/jobs', label: 'Jobs', icon: ListTodo },
  { href: '/candidates', label: 'Review Queue', icon: ListChecks },
  { href: '/inventions', label: 'Invention Registry', icon: BookMarked },
  { href: '/knowledge-graph', label: 'Knowledge Graph', icon: Share2 },
  { href: '/research-intelligence', label: 'Research Intelligence', icon: Microscope },
  { href: '/publication-planner', label: 'Publication Planner', icon: GraduationCap },
  { href: '/revision-inbox', label: 'Revision Inbox', icon: Inbox },
  { href: '/reconciliation', label: 'Reconciliation', icon: Scale },
  { href: '/audit-log', label: 'Audit Log', icon: ScrollText },
  { href: '/exports', label: 'Exports', icon: DownloadCloud },
  { href: '/roles', label: 'Roles', icon: Users },
  { href: '/drive-permissions', label: 'Drive Permissions', icon: CloudCog },
  { href: '/founder-review', label: 'Review Command Center', icon: ShieldCheck },
  { href: '/invention-families', label: 'Family Explorer', icon: GitBranch },
  { href: '/portfolio-reconciliation', label: 'Portfolio Reconciliation', icon: PieChart },
];

export function AppShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const { user } = useUser();
  const { signOut } = useClerk();
  const revisionInboxSummary = useGetRevisionInboxSummary({
    query: { refetchInterval: 60_000, queryKey: ['revision-inbox-summary-nav'] },
  });
  const revisionInboxBadge = revisionInboxSummary.data?.totalPending ?? 0;

  return (
    <div className="min-h-[100dvh] w-full flex bg-gray-50">
      <aside className="w-64 shrink-0 border-r border-gray-200 bg-white flex flex-col h-[100dvh] sticky top-0">
        <div className="flex items-center gap-2.5 px-5 py-5 border-b border-gray-100">
          <img src={`${basePath}/logo.svg`} alt="" className="h-8 w-8" />
          <div className="leading-tight flex-1 min-w-0">
            <div className="text-sm font-semibold text-gray-900">
              InventoraX OS
            </div>
            <div className="text-xs text-gray-500">VND TECH LLC</div>
          </div>
          <NotificationCenter />
        </div>
        <nav className="flex-1 min-h-0 overflow-y-auto py-3 px-3 space-y-0.5">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = location === href;
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                  active
                    ? 'bg-gray-900 text-white'
                    : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900',
                )}
              >
                <Icon className="h-4 w-4" />
                <span className="flex-1">{label}</span>
                {href === '/revision-inbox' && revisionInboxBadge > 0 && (
                  <span
                    className={cn(
                      'ml-auto rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                      active ? 'bg-white text-gray-900' : 'bg-amber-100 text-amber-800',
                    )}
                  >
                    {revisionInboxBadge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-gray-100 p-3">
          <div className="flex items-center justify-between rounded-md px-2 py-2">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-gray-900">
                {user?.fullName || user?.primaryEmailAddress?.emailAddress || 'Signed in'}
              </div>
              <div className="truncate text-xs text-gray-500">
                {user?.primaryEmailAddress?.emailAddress}
              </div>
            </div>
            <button
              type="button"
              onClick={() => signOut({ redirectUrl: basePath || '/' })}
              className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
              title="Log out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-8 py-8">{children}</div>
      </main>
    </div>
  );
}
