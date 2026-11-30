/**
 * Dashboard statistics from real database values (Day 4, C15).
 *
 * Scope = the same visibility rule as the history (recordings-scope.ts): an employee sees counts of
 * their own recordings, a manager counts of their direct reports' recordings, a company admin counts
 * of the whole organization. Soft-deleted recordings are never counted.
 *
 * - totals are LIFETIME counts within the caller's scope (owner clarification). "recordings" counts
 *   every non-deleted row, so uploaded + failed + uploading = recordings; the breakdowns (by
 *   employee, by category, by day) count the same rows.
 * - byDay covers today and the previous 29 days (30 entries, zero-filled, oldest first), by the call
 *   date (recording_date) with "today" taken in India time (Asia/Kolkata).
 * - byEmployee lists the 10 employees with the most recordings.
 * - analysis: AI analysis is not built yet, so "pending" is the number of uploaded recordings and
 *   "analysed" is always 0.
 * - employees: total and active employee records in scope (organization / direct reports); null for
 *   an employee, who has no team.
 * One transaction runs 4 to 5 aggregate queries (no per-row queries). Every query uses bound
 * parameters, repeats the organization condition and runs under Row-Level Security.
 */
import { isValidEmployeeId } from '../../common/tenant-identifiers.js';
import { type AuthenticatedTenantContext, withTenantTransaction } from '../../database/connection.js';
import type { TenantRoleCode } from '../../middleware/authorization.middleware.js';
import { UnexpectedRecordingRowError } from '../recordings/recordings.service.js';
import { RECORDING_TIME_ZONE, calendarDateIn } from '../recordings/recordings.validation.js';
import { type VisibilityScope, TEAM_EMPLOYEE_IDS_SQL, scopeOf, visibilitySql } from '../recordings/recordings-scope.js';

export const DASHBOARD_DAYS = 30;
export const TOP_EMPLOYEES = 10;
export const MAX_CATEGORIES = 50;

export interface DashboardStats {
  readonly scope: VisibilityScope;
  readonly totals: { readonly recordings: number; readonly uploaded: number; readonly failed: number; readonly uploading: number };
  readonly employees: { readonly total: number; readonly active: number } | null;
  readonly analysis: { readonly pending: number; readonly analysed: 0 };
  readonly byEmployee: readonly { readonly employeeId: string; readonly employeeCode: string; readonly fullName: string; readonly recordings: number }[];
  readonly byCategory: readonly { readonly categoryId: string; readonly name: string; readonly recordings: number }[];
  readonly byDay: readonly { readonly date: string; readonly recordings: number }[];
}

const RECORDING_BASE = 'FROM public.call_recordings r WHERE r.organization_id = $1 AND r.deleted_at IS NULL AND ';

export function buildDashboardSql(role: TenantRoleCode) {
  const scope = visibilitySql(role);
  const joined = (join: string) =>
    `FROM public.call_recordings r ${join} WHERE r.organization_id = $1 AND r.deleted_at IS NULL AND ${scope}`;
  const employeeJoin = 'JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id';
  const categoryJoin = 'JOIN public.call_categories c ON c.category_id = r.category_id AND c.organization_id = r.organization_id';
  const employeesSql =
    scopeOf(role) === 'team'
      ? 'SELECT count(*) AS total, count(*) FILTER (WHERE x.employment_status = \'active\') AS active ' +
        `FROM public.employees x WHERE x.organization_id = $1 AND x.employee_id IN (${TEAM_EMPLOYEE_IDS_SQL})`
      : scopeOf(role) === 'organization'
        ? 'SELECT count(*) AS total, count(*) FILTER (WHERE x.employment_status = \'active\') AS active ' +
          'FROM public.employees x WHERE x.organization_id = $1 AND $2::bigint IS NOT NULL'
        : null;
  return {
    totals:
      'SELECT count(*) AS recordings, ' +
      "count(*) FILTER (WHERE r.upload_status = 'uploaded') AS uploaded, " +
      "count(*) FILTER (WHERE r.upload_status = 'failed') AS failed, " +
      "count(*) FILTER (WHERE r.upload_status = 'uploading') AS uploading " +
      `${RECORDING_BASE}${scope}`,
    employees: employeesSql,
    byEmployee:
      'SELECT e.employee_id, e.employee_code, e.full_name, count(*) AS recordings ' +
      `${joined(employeeJoin)} GROUP BY e.employee_id, e.employee_code, e.full_name ` +
      `ORDER BY count(*) DESC, e.full_name, e.employee_id LIMIT ${String(TOP_EMPLOYEES)}`,
    byCategory:
      'SELECT c.category_id, c.category_name, count(*) AS recordings ' +
      `${joined(categoryJoin)} GROUP BY c.category_id, c.category_name ` +
      `ORDER BY count(*) DESC, c.category_name, c.category_id LIMIT ${String(MAX_CATEGORIES)}`,
    byDay:
      "SELECT to_char(r.recording_date, 'YYYY-MM-DD') AS day, count(*) AS recordings " +
      `${RECORDING_BASE}${scope} AND r.recording_date BETWEEN $3::date AND $4::date ` +
      'GROUP BY r.recording_date',
  };
}

/** The 30 dates (oldest first) ending today in India time. */
export function dashboardDays(now: Date): string[] {
  const [year, month, day] = calendarDateIn(RECORDING_TIME_ZONE, now).split('-').map(Number);
  const end = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  return Array.from({ length: DASHBOARD_DAYS }, (_, index) =>
    new Date(end - (DASHBOARD_DAYS - 1 - index) * 86_400_000).toISOString().slice(0, 10),
  );
}

const count = (value: unknown): number => {
  if (typeof value !== 'string' || !/^[0-9]{1,15}$/.test(value)) {
    throw new UnexpectedRecordingRowError();
  }
  return Number(value);
};
const text = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new UnexpectedRecordingRowError();
  }
  return value;
};
/** employees.employee_id is a UUID (migration 017). */
const employeeIdText = (value: unknown): string => {
  if (!isValidEmployeeId(value)) {
    throw new UnexpectedRecordingRowError();
  }
  return value;
};

const id = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) {
    throw new UnexpectedRecordingRowError();
  }
  return value;
};
const single = (rows: readonly Record<string, unknown>[]): Record<string, unknown> => {
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    throw new UnexpectedRecordingRowError();
  }
  return row;
};

export async function getDashboardStats(
  context: AuthenticatedTenantContext,
  role: TenantRoleCode,
  now: Date = new Date(),
): Promise<DashboardStats> {
  const sql = buildDashboardSql(role);
  const days = dashboardDays(now);
  const first = days[0];
  const last = days[days.length - 1];
  if (first === undefined || last === undefined) {
    throw new UnexpectedRecordingRowError();
  }
  const base = [context.organizationId, context.userId];

  const result = await withTenantTransaction(context, async (client) => {
    const totals = await client.query(sql.totals, base);
    const employees = sql.employees === null ? null : await client.query(sql.employees, base);
    const byEmployee = await client.query(sql.byEmployee, base);
    const byCategory = await client.query(sql.byCategory, base);
    const byDay = await client.query(sql.byDay, [...base, first, last]);
    return {
      totals: totals.rows,
      employees: employees === null ? null : employees.rows,
      byEmployee: byEmployee.rows,
      byCategory: byCategory.rows,
      byDay: byDay.rows,
    };
  });

  const totalsRow = single(result.totals);
  const uploaded = count(totalsRow['uploaded']);
  const perDay = new Map<string, number>();
  for (const row of result.byDay) {
    perDay.set(text(row['day']), count(row['recordings']));
  }
  const employeesRow = result.employees === null ? null : single(result.employees);

  return {
    scope: scopeOf(role),
    totals: {
      recordings: count(totalsRow['recordings']),
      uploaded,
      failed: count(totalsRow['failed']),
      uploading: count(totalsRow['uploading']),
    },
    employees: employeesRow === null ? null : { total: count(employeesRow['total']), active: count(employeesRow['active']) },
    analysis: { pending: uploaded, analysed: 0 },
    byEmployee: result.byEmployee.map((row) => ({
      employeeId: employeeIdText(row['employee_id']),
      employeeCode: text(row['employee_code']),
      fullName: text(row['full_name']),
      recordings: count(row['recordings']),
    })),
    byCategory: result.byCategory.map((row) => ({
      categoryId: id(row['category_id']),
      name: text(row['category_name']),
      recordings: count(row['recordings']),
    })),
    byDay: days.map((date) => ({ date, recordings: perDay.get(date) ?? 0 })),
  };
}
