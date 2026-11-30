/**
 * Unit tests for src/modules/dashboard/dashboard.service.ts (Day 4, C15). The database module is a
 * complete fake; rows are fabricated. The real counts are compared with PostgreSQL in the opt-in
 * Day 4 integration test. No database, network or .env access.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), query: vi.fn() }));
vi.mock('../../src/database/connection.js', () => ({ withTenantTransaction: mocks.withTenantTransaction }));
// recordings.service.ts (the home of UnexpectedRecordingRowError) creates the real logger at import time.
vi.mock('../../src/common/logger.js', () => ({
  logger: { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

import { UnexpectedRecordingRowError } from '../../src/modules/recordings/recordings.service.js';
import { visibilitySql } from '../../src/modules/recordings/recordings-scope.js';
import { buildDashboardSql, dashboardDays, getDashboardStats } from '../../src/modules/dashboard/dashboard.service.js';

const CONTEXT = { organizationId: 'org_fake_d4', userId: '4242' } as const;
/** 20:00 UTC on 25 November is already 26 November in India. */
const NOW = new Date('2026-11-25T20:00:00.000Z');

interface FakeData {
  totals: Record<string, string>;
  employees: Record<string, string>;
  byEmployee: Record<string, string>[];
  byCategory: Record<string, string>[];
  byDay: Record<string, string>[];
}
let data: FakeData;

beforeEach(() => {
  mocks.query.mockReset();
  mocks.withTenantTransaction.mockReset();
  data = {
    totals: { recordings: '7', uploaded: '5', failed: '1', uploading: '1' },
    employees: { total: '6', active: '5' },
    byEmployee: [
      { employee_id: '00000000-0000-4000-8000-000000000055', employee_code: 'D3V-EMP-02', full_name: 'Fake Employee B', recordings: '4' },
      { employee_id: '00000000-0000-4000-8000-000000000054', employee_code: 'D3V-EMP-01', full_name: 'Fake Employee A', recordings: '3' },
    ],
    byCategory: [
      { category_id: '1', category_name: 'Fake Category A', recordings: '5' },
      { category_id: '2', category_name: 'Fake Category B', recordings: '2' },
    ],
    byDay: [
      { day: '2026-11-24', recordings: '6' },
      { day: '2026-11-26', recordings: '1' },
      { day: '2026-01-01', recordings: '9' }, // outside the window: must be ignored
    ],
  };
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FILTER (WHERE r.upload_status')) return { rows: [data.totals] };
    if (sql.includes('FROM public.employees x')) return { rows: [data.employees] };
    if (sql.includes('GROUP BY e.employee_id')) return { rows: data.byEmployee };
    if (sql.includes('GROUP BY c.category_id')) return { rows: data.byCategory };
    if (sql.includes('GROUP BY r.recording_date')) return { rows: data.byDay };
    throw new Error('unexpected SQL in test');
  });
});

describe('dashboardDays', () => {
  it('is today and the previous 29 days, oldest first, with today taken in India time', () => {
    const days = dashboardDays(NOW);
    expect(days).toHaveLength(30);
    expect(days[0]).toBe('2026-10-28');
    expect(days[29]).toBe('2026-11-26');
    expect(new Set(days).size).toBe(30);
  });

  it('crosses a year boundary correctly', () => {
    const days = dashboardDays(new Date('2027-01-10T06:00:00.000Z'));
    expect(days[0]).toBe('2026-12-12');
    expect(days[29]).toBe('2027-01-10');
  });
});

describe('buildDashboardSql', () => {
  it.each(['EMPLOYEE', 'MANAGER', 'COMPANY_ADMIN'] as const)('%s: every recording statement uses organization, deletion and the shared visibility rule', (role) => {
    const sql = buildDashboardSql(role);
    for (const statement of [sql.totals, sql.byEmployee, sql.byCategory, sql.byDay]) {
      expect(statement).toContain('r.organization_id = $1');
      expect(statement).toContain('r.deleted_at IS NULL');
      expect(statement).toContain(visibilitySql(role));
      expect(statement).not.toMatch(/\bDELETE\b|\bUPDATE\b|\bINSERT\b/i);
    }
    expect(sql.byDay).toContain('BETWEEN $3::date AND $4::date');
  });

  it('the employee count is limited to the team for a manager, the organization for an admin, and absent for an employee', () => {
    expect(buildDashboardSql('EMPLOYEE').employees).toBeNull();
    expect(buildDashboardSql('MANAGER').employees).toContain('x.employee_id IN (SELECT t.employee_id');
    expect(buildDashboardSql('COMPANY_ADMIN').employees).toContain('x.organization_id = $1');
    expect(buildDashboardSql('COMPANY_ADMIN').employees).toContain('$2::bigint IS NOT NULL');
  });
});

describe('getDashboardStats', () => {
  it('returns lifetime totals, the employee count, top lists and 30 zero-filled days for an admin', async () => {
    const stats = await getDashboardStats(CONTEXT, 'COMPANY_ADMIN', NOW);

    expect(stats.scope).toBe('organization');
    expect(stats.totals).toEqual({ recordings: 7, uploaded: 5, failed: 1, uploading: 1 });
    expect(stats.employees).toEqual({ total: 6, active: 5 });
    expect(stats.analysis).toEqual({ pending: 5, analysed: 0 });
    expect(stats.byEmployee).toEqual([
      { employeeId: '00000000-0000-4000-8000-000000000055', employeeCode: 'D3V-EMP-02', fullName: 'Fake Employee B', recordings: 4 },
      { employeeId: '00000000-0000-4000-8000-000000000054', employeeCode: 'D3V-EMP-01', fullName: 'Fake Employee A', recordings: 3 },
    ]);
    expect(stats.byCategory).toEqual([
      { categoryId: '1', name: 'Fake Category A', recordings: 5 },
      { categoryId: '2', name: 'Fake Category B', recordings: 2 },
    ]);
    expect(stats.byDay).toHaveLength(30);
    expect(stats.byDay.find((entry) => entry.date === '2026-11-24')).toEqual({ date: '2026-11-24', recordings: 6 });
    expect(stats.byDay.find((entry) => entry.date === '2026-11-26')).toEqual({ date: '2026-11-26', recordings: 1 });
    expect(stats.byDay.find((entry) => entry.date === '2026-11-25')).toEqual({ date: '2026-11-25', recordings: 0 });
    expect(stats.byDay.reduce((sum, entry) => sum + entry.recordings, 0)).toBe(7);
  });

  it('runs 5 aggregate queries in ONE transaction with bound parameters (no per-row queries)', async () => {
    await getDashboardStats(CONTEXT, 'COMPANY_ADMIN', NOW);

    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual(CONTEXT);
    expect(mocks.query).toHaveBeenCalledTimes(5);
    const byDayCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('GROUP BY r.recording_date'));
    expect(byDayCall?.[1]).toEqual(['org_fake_d4', '4242', '2026-10-28', '2026-11-26']);
  });

  it('an employee gets own-scope counts, no employee count and only 4 queries', async () => {
    const stats = await getDashboardStats(CONTEXT, 'EMPLOYEE', NOW);
    expect(stats.scope).toBe('own');
    expect(stats.employees).toBeNull();
    expect(mocks.query).toHaveBeenCalledTimes(4);
  });

  it('a manager gets the team scope', async () => {
    const stats = await getDashboardStats(CONTEXT, 'MANAGER', NOW);
    expect(stats.scope).toBe('team');
    expect(stats.employees).toEqual({ total: 6, active: 5 });
  });

  it('empty data gives zeros, empty lists and 30 empty days', async () => {
    data.totals = { recordings: '0', uploaded: '0', failed: '0', uploading: '0' };
    data.employees = { total: '0', active: '0' };
    data.byEmployee = [];
    data.byCategory = [];
    data.byDay = [];

    const stats = await getDashboardStats(CONTEXT, 'MANAGER', NOW);

    expect(stats.totals).toEqual({ recordings: 0, uploaded: 0, failed: 0, uploading: 0 });
    expect(stats.analysis).toEqual({ pending: 0, analysed: 0 });
    expect(stats.byEmployee).toEqual([]);
    expect(stats.byCategory).toEqual([]);
    expect(stats.byDay).toHaveLength(30);
    expect(stats.byDay.every((entry) => entry.recordings === 0)).toBe(true);
  });

  it('fails closed on an unexpected row', async () => {
    data.totals = { recordings: 'many', uploaded: '0', failed: '0', uploading: '0' };
    await expect(getDashboardStats(CONTEXT, 'COMPANY_ADMIN', NOW)).rejects.toBeInstanceOf(UnexpectedRecordingRowError);
  });

  it('never claims that a recording was analysed', async () => {
    const stats = await getDashboardStats(CONTEXT, 'COMPANY_ADMIN', NOW);
    expect(stats.analysis.analysed).toBe(0);
    expect(JSON.stringify(stats)).not.toMatch(/storage|bucket|tenants\//i);
  });
});
