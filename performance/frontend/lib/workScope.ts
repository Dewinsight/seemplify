'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { useUserContext } from '@/lib/hooks';

/**
 * Whose work a page is showing. It comes from the address (`?view=`) and is
 * always limited by the person's role, so there is no remembered mode and a
 * link opens the same thing for everyone who may see it.
 */
export type WorkScope = 'personal' | 'team' | 'organization';

export function useRoles() {
  const { isManager, isHRAdmin, teams } = useUserContext();
  // HR administrators count as managers on the server. They only have a team
  // of their own when a team names them as its lead.
  const leadsTeam = useMemo(() => isManager && (!isHRAdmin || teams.some((team: Record<string, unknown>) => (
    team.isManager === true || team.role === 'line_manager' || team.role === 'team_lead'
  ))), [isHRAdmin, isManager, teams]);
  return { leadsTeam, isHRAdmin, reviewsOthers: isManager || isHRAdmin };
}

export function useWorkScope(): WorkScope {
  const params = useSearchParams();
  const view = params.get('view');
  const { leadsTeam, isHRAdmin } = useRoles();
  if (view === 'team') return leadsTeam ? 'team' : isHRAdmin ? 'organization' : 'personal';
  if (view === 'organization') return isHRAdmin ? 'organization' : leadsTeam ? 'team' : 'personal';
  // Older links name an employee without a view; those are about someone else.
  if (!view && (params.get('employeeId') || params.get('employee'))) {
    return isHRAdmin ? 'organization' : leadsTeam ? 'team' : 'personal';
  }
  return 'personal';
}
