/**
 * Employee UUID migration (015-017): the application's REAL SQL, run against the disposable database
 * ai_call_uuid_migration_test AFTER migration 017, inside a transaction that is always rolled back.
 *
 * Opt-in: switched on only by AICIP_UUID_MIGRATION_TESTS=ai_call_uuid_migration_test. A normal `npm test`
 * skips the whole file and opens no connection. It reads no .env: the owner sets the standard libpq
 * variables in the PowerShell session (PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSWORD) for the table owner
 * of the TEST database. Nothing is printed. It refuses to run on any other database and creates no
 * lasting data (BEGIN ... ROLLBACK). The synthetic data comes from database/uuid_migration/test_seed_synthetic.sql.
 *
 * Because the table owner is subject to FORCE ROW LEVEL SECURITY, the tenant setting is set per
 * transaction exactly as the application does.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Only the SQL text is taken from the services; their database module and logger are never used here.
// (Importing the real ones would load the application configuration, which this test must not need.)
vi.mock('../../src/database/connection.js', () => ({ withTenantTransaction: vi.fn() }));
vi.mock('../../src/common/logger.js', () => ({
  logger: { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

import {
  ACTIVE_REPORTS_SQL,
  EMPLOYEE_VIEW_SQL,
  LIST_EMPLOYEES_SQL,
  MANAGER_CHAIN_SQL,
  UPDATE_EMPLOYEE_SQL,
} from '../../src/modules/employees/employees.service.js';
import { buildDashboardSql } from '../../src/modules/dashboard/dashboard.service.js';
import { buildDetailSql, buildEmployeeOptionsSql, buildHistoryStatements } from '../../src/modules/recordings/recordings-history.service.js';
import type { HistoryQuery } from '../../src/modules/recordings/recordings-query.validation.js';
import { isValidEmployeeId } from '../../src/common/tenant-identifiers.js';

const TEST_DATABASE = 'ai_call_uuid_migration_test';
const ENABLED = process.env.AICIP_UUID_MIGRATION_TESTS === TEST_DATABASE;
const ORG_A = 'uuidtest_org_a';
const ORG_B = 'uuidtest_org_b';

const NO_FILTERS: HistoryQuery = {
  page: 1, pageSize: 50, from: null, to: null, categoryId: null, productServiceId: null,
  employeeId: null, uploadStatus: null, search: null, sortBy: null, sortDirection: null,
};

describe.skipIf(!ENABLED)('employee UUID migration: application SQL against the migrated test database', () => {
  let client: pg.Client;
  const ids: Record<string, { uuid: string; legacy: string; userId: string | null }> = {};

  const q = async (sql: string, values: unknown[] = []) => (await client.query(sql, values)).rows as Record<string, unknown>[];
  const useOrg = async (org: string) => {
    await client.query("SELECT set_config('app.current_organization_id', $1, true)", [org]);
  };

  beforeAll(async () => {
    client = new pg.Client();
    await client.connect();
    const db = await q('SELECT current_database() AS db, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su');
    if (db[0]?.['db'] !== TEST_DATABASE || db[0]?.['su'] !== false) {
      await client.end();
      throw new Error('REFUSED: not the disposable test database, or a superuser login');
    }
    await client.query('BEGIN');
    await useOrg(ORG_A);
    const state = await q(
      "SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'public.employees'::regclass AND attname = 'employee_id'",
    );
    if (state[0]?.['t'] !== 'uuid') {
      throw new Error('REFUSED: migration 017 is not applied (employees.employee_id is not uuid)');
    }
    for (const row of await q('SELECT employee_code, employee_id::text AS uuid, legacy_employee_id::text AS legacy, user_id::text AS user_id FROM public.employees')) {
      ids[String(row['employee_code'])] = { uuid: String(row['uuid']), legacy: String(row['legacy']), userId: row['user_id'] === null ? null : String(row['user_id']) };
    }
  });

  afterAll(async () => {
    if (client !== undefined) {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  });

  const a = (code: string) => {
    const found = ids[code];
    if (found === undefined) throw new Error(`seed employee ${code} not found`);
    return found;
  };

  it('LIST_EMPLOYEES_SQL returns UUID ids and UUID manager ids, in organization A only', async () => {
    const rows = await q(LIST_EMPLOYEES_SQL, [ORG_A]);
    expect(rows.length).toBeGreaterThanOrEqual(7);
    for (const row of rows) {
      expect(isValidEmployeeId(row['employee_id'])).toBe(true);
      if (row['manager_employee_id'] !== null) expect(isValidEmployeeId(row['manager_employee_id'])).toBe(true);
    }
    const a3 = rows.find((row) => row['employee_code'] === 'UT-A-003');
    expect(a3?.['manager_employee_id']).toBe(a('UT-A-002').uuid);
    expect(rows.some((row) => row['employee_code'] === 'UT-B-001')).toBe(false);
  });

  it('EMPLOYEE_VIEW_SQL finds an employee by UUID and by nothing else', async () => {
    const view = await q(EMPLOYEE_VIEW_SQL, [ORG_A, a('UT-A-003').uuid]);
    expect(view).toHaveLength(1);
    expect(view[0]?.['employee_code']).toBe('UT-A-003');
    expect(await q(EMPLOYEE_VIEW_SQL, [ORG_A, '00000000-0000-4000-8000-00000000ffff'])).toHaveLength(0);
    // an employee of another organization is not found even with the right UUID
    await useOrg(ORG_B);
    const b = await q('SELECT employee_id::text AS uuid FROM public.employees WHERE employee_code = $1', ['UT-B-001']);
    await useOrg(ORG_A);
    expect(await q(EMPLOYEE_VIEW_SQL, [ORG_A, b[0]?.['uuid']])).toHaveLength(0);
  });

  it('MANAGER_CHAIN_SQL detects a reporting cycle with UUIDs', async () => {
    const cycle = await q(MANAGER_CHAIN_SQL, [ORG_A, a('UT-A-003').uuid, a('UT-A-001').uuid]);
    expect(cycle[0]?.['blocked']).toBe(true); // A-003 reports (through A-002) to A-001: A-001 cannot report to A-003
    const fine = await q(MANAGER_CHAIN_SQL, [ORG_A, a('UT-A-001').uuid, a('UT-A-003').uuid]);
    expect(fine[0]?.['blocked']).toBe(false);
  });

  it('UPDATE_EMPLOYEE_SQL sets and clears the manager with a UUID, and the legacy id follows', async () => {
    const params = (managerChanged: boolean, manager: string | null) =>
      [ORG_A, a('UT-A-007').uuid, false, null, false, null, managerChanged, manager, false, null, false, null];
    await client.query('SAVEPOINT s');
    await q(UPDATE_EMPLOYEE_SQL, params(true, a('UT-A-001').uuid));
    const set = await q('SELECT manager_employee_id::text AS m, legacy_manager_employee_id::text AS l FROM public.employees WHERE employee_code = $1', ['UT-A-007']);
    expect(set[0]).toEqual({ m: a('UT-A-001').uuid, l: a('UT-A-001').legacy });
    await q(UPDATE_EMPLOYEE_SQL, params(true, null));
    const cleared = await q('SELECT manager_employee_id AS m, legacy_manager_employee_id AS l FROM public.employees WHERE employee_code = $1', ['UT-A-007']);
    expect(cleared[0]).toEqual({ m: null, l: null });
    await client.query('ROLLBACK TO SAVEPOINT s');
  });

  it('ACTIVE_REPORTS_SQL counts direct reports by UUID', async () => {
    const reports = await q(ACTIVE_REPORTS_SQL, [ORG_A, a('UT-A-002').uuid]);
    expect(Object.values(reports[0] ?? {})[0]).toBe(true);
  });

  it('history: the employeeId filter, the role scopes and the detail SQL work with UUIDs and match the legacy BIGINT relationships', async () => {
    const adminContext = { organizationId: ORG_A, userId: '1' } as const;
    const allRows = await q(buildHistoryStatements(adminContext, 'COMPANY_ADMIN', NO_FILTERS).listSql, buildHistoryStatements(adminContext, 'COMPANY_ADMIN', NO_FILTERS).listValues);
    for (const row of allRows) expect(isValidEmployeeId(row['employee_id'])).toBe(true);
    const filter = { ...NO_FILTERS, employeeId: a('UT-A-003').uuid };
    const built = buildHistoryStatements(adminContext, 'COMPANY_ADMIN', filter);
    const filtered = await q(built.countSql, built.countValues);
    const legacy = await q(
      "SELECT count(*)::text AS n FROM public.call_recordings r WHERE r.organization_id = $1 AND r.deleted_at IS NULL AND r.legacy_employee_id = $2::bigint",
      [ORG_A, a('UT-A-003').legacy],
    );
    expect(Object.values(filtered[0] ?? {})[0]).toBe(legacy[0]?.['n']);

    // MANAGER scope: direct reports of A-001 (A-002 and A-005), computed independently with legacy ids
    const managerUser = a('UT-A-001').userId ?? '';
    const managerContext = { organizationId: ORG_A, userId: managerUser } as const;
    const team = buildHistoryStatements(managerContext, 'MANAGER', NO_FILTERS);
    const teamCount = await q(team.countSql, team.countValues);
    const expectedTeam = await q(
      "SELECT count(*)::text AS n FROM public.call_recordings r JOIN public.employees e ON e.legacy_employee_id = r.legacy_employee_id AND e.organization_id = r.organization_id " +
        'WHERE r.organization_id = $1 AND r.deleted_at IS NULL AND e.legacy_manager_employee_id = $2::bigint',
      [ORG_A, a('UT-A-001').legacy],
    );
    expect(Object.values(teamCount[0] ?? {})[0]).toBe(expectedTeam[0]?.['n']);

    // EMPLOYEE scope: own uploads only
    const own = buildHistoryStatements({ organizationId: ORG_A, userId: a('UT-A-003').userId ?? '' }, 'EMPLOYEE', NO_FILTERS);
    expect((await q(own.countSql, own.countValues)).length).toBe(1);

    // detail and employee options
    const first = allRows[0];
    expect(first).toBeDefined();
    const detail = await q(buildDetailSql('COMPANY_ADMIN'), [ORG_A, '1', first?.['recording_id']]);
    expect(detail).toHaveLength(1);
    expect(isValidEmployeeId(detail[0]?.['employee_id'])).toBe(true);
    const options = await q(buildEmployeeOptionsSql('COMPANY_ADMIN'), [ORG_A, '1', 'UUID Test', 50]);
    for (const option of options) expect(isValidEmployeeId(option['employee_id'])).toBe(true);
  });

  it('dashboard: byEmployee returns UUIDs and the team totals match the legacy relationships', async () => {
    const sql = buildDashboardSql('COMPANY_ADMIN');
    const rows = await q(sql.byEmployee, [ORG_A, '1']);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(isValidEmployeeId(row['employee_id'])).toBe(true);
    const managerSql = buildDashboardSql('MANAGER');
    const teamEmployees = await q(managerSql.employees ?? 'SELECT 0', [ORG_A, a('UT-A-001').userId ?? '']);
    const expected = await q('SELECT count(*)::text AS n FROM public.employees WHERE organization_id = $1 AND legacy_manager_employee_id = $2::bigint', [ORG_A, a('UT-A-001').legacy]);
    expect(teamEmployees[0]?.['total']).toBe(expected[0]?.['n']);
  });

  it('data: every legacy/UUID pair identifies one employee, nothing is orphaned or crosses organizations', async () => {
    for (const org of [ORG_A, ORG_B]) {
      await useOrg(org);
      const bad = await q(
        `SELECT
           (SELECT count(*) FROM public.employees e JOIN public.employees m ON m.employee_id = e.manager_employee_id AND m.organization_id = e.organization_id
             WHERE m.legacy_employee_id IS DISTINCT FROM e.legacy_manager_employee_id)::int AS manager_mismatch,
           (SELECT count(*) FROM public.call_recordings r LEFT JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id
             WHERE e.legacy_employee_id IS DISTINCT FROM r.legacy_employee_id)::int AS recording_mismatch,
           (SELECT count(*) FROM public.employees WHERE (manager_employee_id IS NULL) <> (legacy_manager_employee_id IS NULL))::int AS manager_half_set`,
      );
      expect(bad[0]).toEqual({ manager_mismatch: 0, recording_mismatch: 0, manager_half_set: 0 });
    }
    await useOrg(ORG_A);
  });
});
