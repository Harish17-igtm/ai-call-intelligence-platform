/**
 * Unit tests for src/modules/departments/departments.service.ts (Day 2, C6).
 *
 * The database module is a complete fake: withTenantTransaction runs the work with a fake client
 * whose query function records every statement. No database, network or .env access. All values
 * are fabricated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), query: vi.fn() }));

vi.mock('../../src/database/connection.js', () => ({
  withTenantTransaction: mocks.withTenantTransaction,
}));

import {
  DuplicateDepartmentError,
  INSERT_DEPARTMENT_SQL,
  LIST_DEPARTMENTS_SQL,
  MAX_DEPARTMENTS,
  UnexpectedDepartmentRowError,
  createDepartment,
  listDepartments,
} from '../../src/modules/departments/departments.service.js';

const CONTEXT = { organizationId: 'org_fake_c6', userId: '4242' } as const;
const CREATED_AT = new Date('2026-11-24T10:00:00.000Z');
const ROW = {
  department_id: '12',
  department_name: 'Fake Sales Team',
  description: null,
  status: 'active',
  created_at: CREATED_AT,
};
const DEPARTMENT = {
  departmentId: '12',
  name: 'Fake Sales Team',
  description: null,
  status: 'active',
  createdAt: '2026-11-24T10:00:00.000Z',
};

beforeEach(() => {
  mocks.query.mockReset();
  mocks.withTenantTransaction.mockReset();
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
});

describe('listDepartments', () => {
  it('runs one query in the authenticated tenant transaction and maps the rows', async () => {
    mocks.query.mockResolvedValue({ rows: [ROW, { ...ROW, department_id: '13', department_name: 'Fake Support', description: 'Fake text', status: 'inactive' }] });

    const departments = await listDepartments(CONTEXT);

    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual(CONTEXT);
    expect(mocks.query).toHaveBeenCalledWith(LIST_DEPARTMENTS_SQL, ['org_fake_c6']);
    expect(departments).toEqual([
      DEPARTMENT,
      { departmentId: '13', name: 'Fake Support', description: 'Fake text', status: 'inactive', createdAt: '2026-11-24T10:00:00.000Z' },
    ]);
  });

  it('filters by the context organization, sorts by name and returns at most 500 rows', () => {
    expect(MAX_DEPARTMENTS).toBe(500);
    expect(LIST_DEPARTMENTS_SQL).toContain('FROM public.departments WHERE organization_id = $1');
    expect(LIST_DEPARTMENTS_SQL).toContain('ORDER BY lower(department_name), department_id LIMIT 500');
    // organization_id is used to filter only; it is never selected or returned.
    expect(LIST_DEPARTMENTS_SQL.slice(0, LIST_DEPARTMENTS_SQL.indexOf(' FROM '))).not.toContain('organization_id');
  });

  it('returns an empty list when the organization has no departments', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    await expect(listDepartments(CONTEXT)).resolves.toEqual([]);
  });

  it.each([
    ['a numeric id', { ...ROW, department_id: 12 }],
    ['a missing name', { ...ROW, department_name: undefined }],
    ['an unknown status', { ...ROW, status: 'deleted' }],
    ['a text timestamp', { ...ROW, created_at: '2026-11-24' }],
    ['an invalid timestamp', { ...ROW, created_at: new Date('not a date') }],
    ['a numeric description', { ...ROW, description: 5 }],
  ])('fails closed on a row with %s', async (_label, row) => {
    mocks.query.mockResolvedValue({ rows: [row] });

    await expect(listDepartments(CONTEXT)).rejects.toBeInstanceOf(UnexpectedDepartmentRowError);
  });

  it('passes database errors on unchanged', async () => {
    const failure = new Error('fake connection failure');
    mocks.withTenantTransaction.mockRejectedValue(failure);

    await expect(listDepartments(CONTEXT)).rejects.toBe(failure);
  });
});

describe('createDepartment', () => {
  it('inserts with the organization from the authenticated context and returns the new department', async () => {
    mocks.query.mockResolvedValue({ rows: [ROW] });

    const department = await createDepartment(CONTEXT, { name: 'Fake Sales Team', description: null });

    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual(CONTEXT);
    expect(mocks.query).toHaveBeenCalledWith(INSERT_DEPARTMENT_SQL, ['org_fake_c6', 'Fake Sales Team', null]);
    expect(department).toEqual(DEPARTMENT);
  });

  it('writes only the listed columns and never returns the organization id', () => {
    expect(INSERT_DEPARTMENT_SQL).toBe(
      'INSERT INTO public.departments (organization_id, department_name, description) VALUES ($1, $2, $3) ' +
        'RETURNING department_id, department_name, description, status, created_at',
    );
  });

  it('turns a unique violation (same name, any letter case) into DuplicateDepartmentError', async () => {
    mocks.query.mockRejectedValue(Object.assign(new Error('fake duplicate key'), { code: '23505' }));

    await expect(createDepartment(CONTEXT, { name: 'fake sales team', description: null })).rejects.toBeInstanceOf(
      DuplicateDepartmentError,
    );
  });

  it('passes any other database error on unchanged', async () => {
    const failure = Object.assign(new Error('fake check violation'), { code: '23514' });
    mocks.query.mockRejectedValue(failure);

    await expect(createDepartment(CONTEXT, { name: 'Fake', description: null })).rejects.toBe(failure);
  });

  it('fails closed when the insert returns no row', async () => {
    mocks.query.mockResolvedValue({ rows: [] });

    await expect(createDepartment(CONTEXT, { name: 'Fake', description: null })).rejects.toBeInstanceOf(
      UnexpectedDepartmentRowError,
    );
  });
});
