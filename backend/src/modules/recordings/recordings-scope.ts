/**
 * Who may see which recording (Day 4, C13/C14/C15): ONE rule shared by the history list, the
 * detail, the playback link and the dashboard, so they can never disagree.
 *
 * - EMPLOYEE: only recordings the caller uploaded (uploaded_by_user_id = the caller).
 * - MANAGER: recordings of the caller's DIRECT reports (employees.manager_employee_id = the
 *   caller's own employee record; inactive employees included; owner decisions U4, D4-1). A manager
 *   without an employee record sees nothing (the comparison with NULL is never true).
 * - COMPANY_ADMIN: every recording of the organization.
 * Soft-deleted recordings (deleted_at) are never visible to anyone; callers add that condition.
 *
 * The fragments are fixed SQL text with NO values in them: they use the parameters $1 (the
 * organization id from the verified token) and $2 (the user id from the verified token), cast to
 * bigint where needed. They always run in withTenantTransaction, so Row-Level Security applies as
 * well. The alias of call_recordings must be "r".
 */
import type { TenantRoleCode } from '../../middleware/authorization.middleware.js';

const OWN_RECORDINGS = 'r.uploaded_by_user_id = $2::bigint';

/** Employee ids of the caller's direct reports (and nothing when the caller has no employee record). */
export const TEAM_EMPLOYEE_IDS_SQL =
  'SELECT t.employee_id FROM public.employees t WHERE t.organization_id = $1 ' +
  'AND t.manager_employee_id = (SELECT m.employee_id FROM public.employees m ' +
  'WHERE m.organization_id = $1 AND m.user_id = $2::bigint)';

const TEAM_RECORDINGS = `r.employee_id IN (${TEAM_EMPLOYEE_IDS_SQL})`;

export type VisibilityScope = 'own' | 'team' | 'organization';

export function scopeOf(role: TenantRoleCode): VisibilityScope {
  switch (role) {
    case 'EMPLOYEE':
      return 'own';
    case 'MANAGER':
      return 'team';
    case 'COMPANY_ADMIN':
      return 'organization';
    default:
      // Unreachable for a valid role; fail closed instead of widening access.
      throw new TypeError('Unknown role for recording visibility.');
  }
}

/** The SQL condition for the role; `r` is call_recordings. Uses $1 and $2 only. */
export function visibilitySql(role: TenantRoleCode): string {
  switch (scopeOf(role)) {
    case 'own':
      return OWN_RECORDINGS;
    case 'team':
      return TEAM_RECORDINGS;
    case 'organization':
      // Always true for a valid user id. It only keeps $2 referenced: PostgreSQL cannot infer the
      // type of a bound parameter that no statement text mentions.
      return '$2::bigint IS NOT NULL';
  }
}
