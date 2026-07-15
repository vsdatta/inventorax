import { useGetPortfolioReconciliation } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

const CONFIDENCE_VARIANT: Record<string, 'outline' | 'secondary' | 'default'> = {
  low: 'outline',
  medium: 'secondary',
  high: 'default',
};

export function PortfolioReconciliationPage() {
  const query = useGetPortfolioReconciliation();
  const portfolios = query.data?.portfolios ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Portfolio Reconciliation</h1>
        <p className="mt-1 text-sm text-gray-500">
          Per-portfolio breakdown of declared vs. imported vs. unique vs. verified vs. implemented vs. duplicate counts.
          Every number reflects real rows in the registry — a portfolio with no imports yet is shown honestly as
          "awaiting source" rather than hidden.
        </p>
      </div>

      {query.isLoading && <p className="text-sm text-gray-400">Loading…</p>}

      {!query.isLoading && portfolios.length === 0 && (
        <p className="text-sm text-gray-400">No portfolios declared yet.</p>
      )}

      <div className="grid gap-4">
        {portfolios.map((p) => (
          <Card key={p.id}>
            <CardHeader className="flex flex-row items-start justify-between gap-4 pb-2">
              <div>
                <CardTitle className="text-base">{p.name}</CardTitle>
                {p.relationshipNotes && (
                  <p className="mt-1 text-xs text-gray-500 max-w-xl">{p.relationshipNotes}</p>
                )}
              </div>
              <Badge variant={CONFIDENCE_VARIANT[p.confidence] ?? 'outline'}>
                {p.confidence} confidence
              </Badge>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-4 text-center">
                {[
                  ['Declared', p.declaredCount === null ? 'unquantified' : p.declaredCount],
                  ['Imported', p.importedCount],
                  ['Pending', p.pendingCount],
                  ['Unique', p.uniqueCount],
                  ['Verified', p.verifiedCount],
                  ['Implemented', p.implementedCount],
                ].map(([label, value]) => (
                  <div key={label as string}>
                    <div className="text-lg font-semibold text-gray-900">{value}</div>
                    <div className="text-xs text-gray-500">{label}</div>
                  </div>
                ))}
              </div>
              {p.duplicateCount > 0 && (
                <p className="mt-3 text-xs text-gray-500">
                  {p.duplicateCount} imported row{p.duplicateCount === 1 ? '' : 's'} resolved as duplicate/variation of an existing invention.
                </p>
              )}
              <div className="mt-4 flex items-center gap-2">
                <span className="text-xs font-medium text-gray-500">Next action:</span>
                <Badge variant={p.nextAction === 'reconciled' ? 'default' : p.nextAction === 'awaiting source' ? 'outline' : 'secondary'}>
                  {p.nextAction}
                </Badge>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
