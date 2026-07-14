import { Link } from 'wouter';
import { useListInventions } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate, statusTone } from '@/lib/format';

export function InventionRegistryPage() {
  const inventions = useListInventions();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Invention Registry</h1>
        <p className="mt-1 text-sm text-gray-500">
          The permanent, evidence-linked record of every verified and in-progress invention.
        </p>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>AI assistance</TableHead>
                <TableHead>Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {inventions.data?.length ? (
                inventions.data.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell>
                      <Link href={`/inventions/${inv.id}`} className="font-medium text-gray-900 underline underline-offset-2">
                        {inv.title}
                      </Link>
                    </TableCell>
                    <TableCell><Badge variant={statusTone(inv.status)}>{inv.status}</Badge></TableCell>
                    <TableCell className="text-gray-500 capitalize">{inv.aiAssistanceUsed}</TableCell>
                    <TableCell className="text-gray-500">{formatDate(inv.updatedAt)}</TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-gray-400 py-10">
                    {inventions.isLoading ? 'Loading…' : 'No inventions registered yet — approve a candidate from the review queue.'}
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
