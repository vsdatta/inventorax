import { useState, useEffect } from 'react';
import { useGetDrivePermissions, useUpdateDrivePermissionPreferences } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Spinner } from '@/components/ui/spinner';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';

export function DrivePermissionsPage() {
  const permissions = useGetDrivePermissions();
  const update = useUpdateDrivePermissionPreferences();
  const { toast } = useToast();
  const [consent, setConsent] = useState(false);

  useEffect(() => {
    if (permissions.data) setConsent(permissions.data.consentGiven === 'yes');
  }, [permissions.data]);

  async function toggleConsent(value: boolean) {
    const previous = consent;
    setConsent(value);
    try {
      await update.mutateAsync({ data: { consentGiven: value ? 'yes' : 'no' } });
      await permissions.refetch();
      toast({ title: 'Preference saved' });
    } catch (error) {
      setConsent(previous);
      toast({ title: 'Failed to update preference', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    }
  }

  const data = permissions.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Google Drive Permissions</h1>
        <p className="mt-1 text-sm text-gray-500">
          Readiness and consent for a future broader Drive import. This page never requests or
          activates a new Google OAuth scope — that always requires a separate, explicit step
          outside this app.
        </p>
      </div>

      {permissions.isLoading && (
        <div className="flex items-center gap-2 text-sm text-gray-500 py-8 justify-center">
          <Spinner className="size-5" />
          Loading Drive permissions…
        </div>
      )}

      {permissions.isError && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't load Drive permissions</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-4">
            <span>
              {permissions.error instanceof Error
                ? permissions.error.message
                : 'An unexpected error occurred while fetching your permissions.'}
            </span>
            <Button variant="outline" size="sm" onClick={() => permissions.refetch()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {permissions.isSuccess && (
        <>
          <Card>
            <CardHeader><CardTitle className="text-base">Current access</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="text-sm text-gray-500">Scope:</span>
                {(data?.currentScope ?? ['drive.file']).map((s: string) => <Badge key={s} variant="outline">{s}</Badge>)}
              </div>
              <p className="text-sm text-gray-700">{data?.dryRunPreview?.explanation}</p>
              <p className="text-sm text-gray-500">
                Files currently visible under this scope: <span className="font-medium text-gray-900">{data?.dryRunPreview?.filesVisibleUnderCurrentScope ?? 0}</span>
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Broader-scope readiness</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium text-gray-900">I consent to requesting broader Drive access in the future</div>
                  <div className="text-xs text-gray-500">This only records intent — it does not request or grant any new permission now.</div>
                </div>
                <Switch checked={consent} onCheckedChange={toggleConsent} disabled={update.isPending} />
              </div>
              <Button variant="outline" disabled>
                Request broader scope (disabled — requires a separate founder-approved OAuth step)
              </Button>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
