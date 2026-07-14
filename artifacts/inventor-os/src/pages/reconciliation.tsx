import { useGetReconciliation } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

export function ReconciliationPage() {
  const reconciliation = useGetReconciliation();
  const data = reconciliation.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Reconciliation</h1>
        <p className="mt-1 text-sm text-gray-500">
          Tracking the declared body of work (340+ inventions) against what has been formally registered and verified.
        </p>
      </div>

      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            {[
              ['Declared total', data.declaredTotal],
              ['Verified', data.verifiedTotal],
              ['Under review', data.underReviewTotal],
              ['Needs human review', data.requiresHumanReviewTotal],
              ['Duplicates found', data.duplicateTotal],
            ].map(([label, value]) => (
              <Card key={label as string}>
                <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-gray-500">{label}</CardTitle></CardHeader>
                <CardContent><div className="text-2xl font-semibold text-gray-900">{value}</div></CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader><CardTitle>Status breakdown</CardTitle></CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {Object.entries(data.byStatus).map(([status, count]) => (
                <Badge key={status} variant="outline">{status}: {count}</Badge>
              ))}
              {Object.keys(data.byStatus).length === 0 && (
                <p className="text-sm text-gray-400">No inventions registered yet.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Discrepancies ({data.discrepancies.length})</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {data.discrepancies.length === 0 ? (
                <p className="text-sm text-gray-400">No discrepancies detected.</p>
              ) : (
                data.discrepancies.map((d, i) => (
                  <div key={i} className="flex items-start gap-2 text-sm">
                    <Badge variant={d.severity === 'critical' ? 'destructive' : d.severity === 'warning' ? 'secondary' : 'outline'}>
                      {d.severity}
                    </Badge>
                    <span className="text-gray-700">{d.description}</span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
