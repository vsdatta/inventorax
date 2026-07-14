import { useListAuditEvents } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate } from '@/lib/format';

export function AuditLogPage() {
  const events = useListAuditEvents({ limit: 200 });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Audit Log</h1>
        <p className="mt-1 text-sm text-gray-500">
          Immutable history of every action taken in the system. Nothing here can be edited or deleted.
        </p>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Actor</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.data?.length ? (
                events.data.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="text-gray-500 whitespace-nowrap">{formatDate(e.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs text-gray-800">{e.action}</TableCell>
                    <TableCell className="text-gray-500">
                      {e.entityType}
                      {e.entityId ? ` · ${e.entityId}` : ''}
                    </TableCell>
                    <TableCell className="text-gray-500">{e.actorUserId ?? 'system'}</TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-gray-400 py-10">
                    {events.isLoading ? 'Loading…' : 'No audit events yet.'}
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
