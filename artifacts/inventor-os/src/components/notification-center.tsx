import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import {
  useListNotifications,
  useGetNotificationsSummary,
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
  useDismissNotification,
  useReopenNotification,
  type NotificationItem,
} from '@workspace/api-client-react';
import { Bell, CheckCheck, X, RotateCcw, ExternalLink } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

const EVENT_LABEL: Record<NotificationItem['eventType'], string> = {
  ANALYSIS_COMPLETED: 'Analysis completed',
  ANALYSIS_COMPLETED_WITH_WARNINGS: 'Completed with warnings',
  ANALYSIS_FAILED: 'Analysis failed',
  ANALYSIS_PAUSED: 'Analysis paused',
  ANALYSIS_CANCELLED: 'Analysis cancelled',
  FOUNDER_REVIEW_REQUIRED: 'Founder review required',
};

function eventTone(eventType: NotificationItem['eventType']) {
  if (eventType === 'ANALYSIS_FAILED') return 'destructive' as const;
  if (eventType === 'ANALYSIS_COMPLETED_WITH_WARNINGS' || eventType === 'FOUNDER_REVIEW_REQUIRED') {
    return 'secondary' as const;
  }
  return 'default' as const;
}

/**
 * Bell icon + unread badge + dropdown feed for durable Analyze Everything
 * job-completion notifications. Also fires a toast the moment a *new*
 * unread notification appears via polling — never for notifications
 * already unread at mount, so navigating into the app doesn't replay a
 * backlog of toasts for events the founder already knows about.
 */
export function NotificationCenter() {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const seenIdsRef = useRef<Set<string> | null>(null);

  const summary = useGetNotificationsSummary({
    query: { queryKey: ['notifications-summary-bell'], refetchInterval: 15_000 },
  });
  const unreadFeed = useListNotifications(
    { status: 'unread', limit: 50 },
    { query: { queryKey: ['notifications-unread-feed'], refetchInterval: 15_000 } },
  );
  const feed = useListNotifications(
    { limit: 30 },
    { query: { queryKey: ['notifications-feed'], enabled: open } },
  );
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const dismiss = useDismissNotification();
  const reopen = useReopenNotification();

  useEffect(() => {
    const items = unreadFeed.data;
    if (!items) return;
    const ids = new Set(items.map((i) => i.id));
    if (seenIdsRef.current === null) {
      // Baseline on first load — surface nothing retroactively.
      seenIdsRef.current = ids;
      return;
    }
    const newlyArrived = items.filter((i) => !seenIdsRef.current!.has(i.id));
    for (const n of newlyArrived) {
      toast({
        title: EVENT_LABEL[n.eventType],
        description: n.payload?.message ?? n.payload?.projectName,
        variant: n.eventType === 'ANALYSIS_FAILED' ? 'destructive' : undefined,
      });
    }
    seenIdsRef.current = ids;
  }, [unreadFeed.data, toast]);

  const unreadCount = summary.data?.unread ?? 0;
  const items = feed.data ?? [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
          title="Notifications"
          data-testid="button-notification-bell"
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 p-0">
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
          <div className="text-sm font-semibold text-gray-900">Notifications</div>
          {unreadCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={() => markAllRead.mutate(undefined, { onSuccess: () => { feed.refetch(); unreadFeed.refetch(); summary.refetch(); } })}
              data-testid="button-mark-all-read"
            >
              <CheckCheck className="mr-1 h-3.5 w-3.5" />
              Mark all read
            </Button>
          )}
        </div>
        <ScrollArea className="max-h-96">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-gray-500">
              {feed.isLoading ? 'Loading…' : 'No notifications yet.'}
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {items.map((n) => (
                <div
                  key={n.id}
                  className={cn('px-4 py-3', !n.seenAt && 'bg-amber-50/50')}
                  data-testid={`notification-item-${n.id}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Badge variant={eventTone(n.eventType)} className="text-[10px]">
                          {EVENT_LABEL[n.eventType]}
                        </Badge>
                        {!n.seenAt && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
                      </div>
                      <div className="mt-1 text-sm font-medium text-gray-900 truncate">
                        {n.payload?.projectName ?? 'Project'}
                      </div>
                      <div className="text-xs text-gray-600 mt-0.5">{n.payload?.message}</div>
                      <div className="text-[11px] text-gray-400 mt-1">{formatDate(n.createdAt)}</div>
                      <div className="mt-2 flex flex-wrap gap-3 text-xs">
                        {n.projectId && (
                          <Link
                            href={`/projects/${n.projectId}`}
                            className="inline-flex items-center gap-1 text-gray-700 underline underline-offset-2"
                            onClick={() => {
                              if (!n.seenAt) markRead.mutate({ id: n.id });
                            }}
                          >
                            View project <ExternalLink className="h-3 w-3" />
                          </Link>
                        )}
                        {n.eventType === 'FOUNDER_REVIEW_REQUIRED' && (
                          <Link
                            href="/revision-inbox"
                            className="inline-flex items-center gap-1 text-gray-700 underline underline-offset-2"
                            onClick={() => {
                              if (!n.seenAt) markRead.mutate({ id: n.id });
                            }}
                          >
                            Open Revision Inbox <ExternalLink className="h-3 w-3" />
                          </Link>
                        )}
                        {n.payload?.reportObjectPath && (
                          <a
                            href={`${basePath}/api/storage/objects${n.payload.reportObjectPath.replace('/objects', '')}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-gray-700 underline underline-offset-2"
                          >
                            Report <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {(n.eventType === 'ANALYSIS_FAILED' || n.eventType === 'ANALYSIS_PAUSED') && n.projectId && (
                          <Link
                            href={`/projects/${n.projectId}`}
                            className="inline-flex items-center gap-1 text-gray-700 underline underline-offset-2"
                          >
                            {n.payload?.errorMessage ? 'View error details' : 'Retry'}
                          </Link>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col gap-1">
                      {n.dismissedAt ? (
                        <button
                          type="button"
                          className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                          title="Restore"
                          onClick={() => reopen.mutate({ id: n.id }, { onSuccess: () => feed.refetch() })}
                          data-testid={`button-reopen-${n.id}`}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                          title="Dismiss"
                          onClick={() =>
                            dismiss.mutate(
                              { id: n.id },
                              { onSuccess: () => { feed.refetch(); unreadFeed.refetch(); summary.refetch(); } },
                            )
                          }
                          data-testid={`button-dismiss-${n.id}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
