import { useListUsers, useUpdateUserRole } from '@workspace/api-client-react';
import type { UpdateUserRoleInputRole } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';

const ROLES: UpdateUserRoleInputRole[] = [
  'FOUNDER', 'ADMIN', 'RESEARCH_REVIEWER', 'PATENT_REVIEWER',
  'ACADEMIC_REVIEWER', 'CONTRIBUTOR', 'VIEWER',
];

export function RoleManagementPage() {
  const users = useListUsers();
  const updateRole = useUpdateUserRole();
  const { toast } = useToast();

  async function changeRole(id: string, role: UpdateUserRoleInputRole) {
    try {
      await updateRole.mutateAsync({ id, data: { role } });
      users.refetch();
      toast({ title: 'Role updated' });
    } catch (error) {
      toast({
        title: 'Role change failed',
        description: error instanceof Error ? error.message : 'Only FOUNDER may change roles',
        variant: 'destructive',
      });
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Role Management</h1>
        <p className="mt-1 text-sm text-gray-500">
          FOUNDER, ADMIN, RESEARCH_REVIEWER, PATENT_REVIEWER, ACADEMIC_REVIEWER, CONTRIBUTOR, VIEWER.
          Only the FOUNDER account can change a user's role, and FOUNDER retains override authority
          over every review action regardless of the acting reviewer role.
        </p>
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Current role</TableHead>
                <TableHead>Change role</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.data?.length ? users.data.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="text-sm text-gray-700">{u.email ?? u.id}</TableCell>
                  <TableCell><Badge>{u.role}</Badge></TableCell>
                  <TableCell>
                    <Select value={u.role as UpdateUserRoleInputRole} onValueChange={(v) => changeRole(u.id, v as UpdateUserRoleInputRole)}>
                      <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {ROLES.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </TableCell>
                </TableRow>
              )) : (
                <TableRow><TableCell colSpan={3} className="text-center text-gray-400 py-10">
                  {users.isLoading ? 'Loading…' : 'No users found.'}
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
