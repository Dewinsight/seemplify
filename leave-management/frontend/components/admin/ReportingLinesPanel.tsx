'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, UserX } from '@/components/SeemplifyIcons';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/context/AuthContext';
import { leaveRequestsApi } from '@/lib/api';
import { describeApprovalRoute } from '@/lib/utils';
import { EmployeeWithoutLineManager } from '@/types';

const REASON_LABELS: Record<EmployeeWithoutLineManager['reason'], string> = {
  no_team: 'Not in any team',
  team_has_no_line_manager: 'Team has no line manager',
  manages_own_team: 'Line manager of their own team',
};

/**
 * SS-6: HR view of employees whose leave requests do not reach a line manager.
 * Reporting lines are owned by Seemplify Identity, so every fix links there.
 * TODO(SS-9): link each employee to their Identity People profile once merged.
 */
export default function ReportingLinesPanel() {
  const { currentOrganization } = useAuth();
  const [employees, setEmployees] = useState<EmployeeWithoutLineManager[]>([]);
  const [totalMembers, setTotalMembers] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const identityUrl = (process.env.NEXT_PUBLIC_IDP_URL || 'http://localhost:4000').replace(/\/$/, '');
  const organizationId = currentOrganization?.id;
  const structureUrl = organizationId ? `${identityUrl}/organizations/${organizationId}/members?view=structure` : identityUrl;
  const membersUrl = organizationId ? `${identityUrl}/organizations/${organizationId}/members?view=members` : identityUrl;

  async function load() {
    setLoading(true);
    setError('');
    try {
      const response = await leaveRequestsApi.getEmployeesWithoutLineManager();
      setEmployees(response.employees || []);
      setTotalMembers(response.totalMembers || 0);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || 'Unable to load reporting lines.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <section className="space-y-4" data-testid="reporting-lines-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Employees with no line manager</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Leave requests from these employees go to the manager of the team above, or to HR when there is none.
            Reporting lines are managed in Seemplify Identity; fix them there and this list updates automatically.
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="mr-2 h-4 w-4" /> Refresh
          </Button>
          <a href={structureUrl} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent">
            Open team structure <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {loading && <p className="py-8 text-center text-sm text-muted-foreground">Checking reporting lines…</p>}
      {!loading && !error && employees.length === 0 && (
        <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
          Every one of the {totalMembers} employees has a line manager.
        </p>
      )}

      {!loading && employees.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-3">Employee</th>
                <th className="px-4 py-3">Teams</th>
                <th className="px-4 py-3">Why</th>
                <th className="px-4 py-3">Requests go to</th>
                <th className="px-4 py-3">How to fix in Seemplify Identity</th>
              </tr>
            </thead>
            <tbody>
              {employees.map((employee) => {
                const route = describeApprovalRoute(employee.currentRoute, 'other');
                return (
                  <tr key={employee.userId} className="border-b border-border last:border-0 align-top">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 font-medium"><UserX className="h-4 w-4 text-muted-foreground" />{employee.name}</div>
                      <div className="text-xs text-muted-foreground">{employee.email}</div>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {employee.teams.length > 0 ? employee.teams.map((team) => team.name || team.id).join(', ') : '—'}
                    </td>
                    <td className="px-4 py-3">{REASON_LABELS[employee.reason] || employee.reason}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium">{route?.approver}</div>
                      <div className="text-xs text-muted-foreground">{route?.how}</div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-muted-foreground">{employee.fixInstruction}</p>
                      <a href={employee.reason === 'no_team' ? membersUrl : structureUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-primary hover:underline">
                        Open in Seemplify Identity <ExternalLink className="h-3 w-3" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
