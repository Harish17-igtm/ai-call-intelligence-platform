/**
 * Unit tests for src/modules/employees/employees.service.ts (Day 2, C7).
 *
 * The database module is a complete fake: withTenantTransaction runs the work with a fake client
 * that records every statement and answers by SQL text; it reports whether the transaction would
 * have been committed or rolled back. The password service is replaced by a fake hasher. No
 * database, network or .env access. All identities, passwords and hashes are fabricated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), hashPassword: vi.fn() }));

vi.mock('../../src/database/connection.js', () => ({
  withTenantTransaction: mocks.withTenantTransaction,
}));
vi.mock('../../src/modules/auth/password.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/password.service.js')>()),
  hashPassword: mocks.hashPassword,
}));

import * as service from '../../src/modules/employees/employees.service.js';

const {
  ACTIVE_DEPARTMENT_SQL,
  ACTIVE_REPORTS_SQL,
  DEACTIVATE_EMPLOYEE_SQL,
  DEACTIVATE_USER_SQL,
  ELIGIBLE_MANAGER_SQL,
  EMPLOYEE_LIMIT_SQL,
  EMPLOYEE_VIEW_SQL,
  EmployeeRequestError,
  IDENTIFIERS_TAKEN_SQL,
  INSERT_EMPLOYEE_SQL,
  INSERT_USER_SQL,
  LIST_EMPLOYEES_SQL,
  LOCK_SQL,
  LOCK_TARGET_SQL,
  MANAGER_CHAIN_SQL,
  ROLE_ID_SQL,
  UPDATE_EMPLOYEE_SQL,
  UPDATE_USER_NAME_SQL,
  UnexpectedEmployeeDataError,
} = service;

const ORG = 'org_fake_c7';
const CALLER = '4242';
const CONTEXT = { organizationId: ORG, userId: CALLER } as const;
const PASSWORD = 'FAKE-employee-password-0001';
const FAKE_HASH = '$argon2id$v=19$m=19456,t=2,p=1$RkFLRUZBS0U$RkFLRS1FTVBMT1lFRS1IQVNI';

const NAMES: ReadonlyMap<string, string> = new Map([
  [LOCK_SQL, 'lock'],
  [ROLE_ID_SQL, 'role'],
  [ACTIVE_DEPARTMENT_SQL, 'department'],
  [ELIGIBLE_MANAGER_SQL, 'manager'],
  [IDENTIFIERS_TAKEN_SQL, 'identifiers'],
  [EMPLOYEE_LIMIT_SQL, 'limit'],
  [INSERT_USER_SQL, 'insertUser'],
  [INSERT_EMPLOYEE_SQL, 'insertEmployee'],
  [EMPLOYEE_VIEW_SQL, 'view'],
  [LIST_EMPLOYEES_SQL, 'list'],
  [LOCK_TARGET_SQL, 'target'],
  [MANAGER_CHAIN_SQL, 'chain'],
  [UPDATE_EMPLOYEE_SQL, 'updateEmployee'],
  [UPDATE_USER_NAME_SQL, 'updateUserName'],
  [ACTIVE_REPORTS_SQL, 'reports'],
  [DEACTIVATE_EMPLOYEE_SQL, 'deactivateEmployee'],
  [DEACTIVATE_USER_SQL, 'deactivateUser'],
]);

const VIEW_ROW = {
  employee_id: '00000000-0000-4000-8000-000000000601',
  employee_code: 'FAKE-EMP-001',
  full_name: 'Fake Employee',
  designation: null,
  joining_date: '2026-11-01',
  employment_status: 'active',
  user_id: '501',
  email: 'fake.employee@example.test',
  account_status: 'active',
  role_code: 'EMPLOYEE',
  department_id: '12',
  department_name: 'Fake Sales Team',
  manager_employee_id: '00000000-0000-4000-8000-000000000600',
  manager_full_name: 'Fake Manager',
};

const VIEW = {
  employeeId: '00000000-0000-4000-8000-000000000601',
  employeeCode: 'FAKE-EMP-001',
  fullName: 'Fake Employee',
  email: 'fake.employee@example.test',
  roleCode: 'EMPLOYEE',
  accountStatus: 'active',
  employmentStatus: 'active',
  designation: null,
  joiningDate: '2026-11-01',
  department: { departmentId: '12', name: 'Fake Sales Team' },
  manager: { employeeId: '00000000-0000-4000-8000-000000000600', fullName: 'Fake Manager' },
  manageable: true,
};

type Rows = Record<string, unknown>[];
type Answer = Rows | Error;

/** Default answers of the fake database, by statement name. */
const defaults = (): Record<string, Answer> => ({
  lock: [{ pg_advisory_xact_lock: '' }],
  role: [{ role_id: '4' }],
  department: [{ ok: 1 }],
  manager: [{ ok: 1 }],
  identifiers: [{ taken: false }],
  limit: [], // no current subscription: unlimited
  insertUser: [{ user_id: '501' }],
  insertEmployee: [{ employee_id: '00000000-0000-4000-8000-000000000601' }],
  view: [VIEW_ROW],
  list: [VIEW_ROW],
  target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: '501', employment_status: 'active', role_code: 'EMPLOYEE' }],
  chain: [{ blocked: false }],
  updateEmployee: [],
  updateUserName: [],
  reports: [{ has_reports: false }],
  deactivateEmployee: [],
  deactivateUser: [],
});

let answers: Record<string, Answer>;
let statements: { name: string; params: readonly unknown[] | undefined }[];
let outcome: { committed: boolean; rolledBack: boolean };

beforeEach(() => {
  answers = defaults();
  statements = [];
  outcome = { committed: false, rolledBack: false };
  mocks.hashPassword.mockReset();
  mocks.hashPassword.mockResolvedValue(FAKE_HASH);
  mocks.withTenantTransaction.mockReset();
  mocks.withTenantTransaction.mockImplementation(async (_context: unknown, work: (client: unknown) => Promise<unknown>) => {
    const client = {
      query: async (sql: string, params?: readonly unknown[]) => {
        const name = NAMES.get(sql);
        if (name === undefined) {
          throw new Error('unexpected SQL in test');
        }
        statements.push({ name, params });
        const answer = answers[name];
        if (answer instanceof Error) {
          throw answer;
        }
        return { rows: answer ?? [] };
      },
    };
    try {
      const result = await work(client);
      outcome.committed = true;
      return result;
    } catch (error: unknown) {
      outcome.rolledBack = true;
      throw error;
    }
  });
});

const names = (): string[] => statements.map((statement) => statement.name);
const paramsOf = (name: string): readonly unknown[] | undefined => statements.find((statement) => statement.name === name)?.params;
const pgError = (code: string): Error => Object.assign(new Error(`fake database error ${code}`), { code });

const NEW_EMPLOYEE = {
  fullName: 'Fake Employee',
  email: 'fake.employee@example.test',
  employeeCode: 'FAKE-EMP-001',
  password: PASSWORD,
  roleCode: 'EMPLOYEE' as const,
  departmentId: '12',
  managerEmployeeId: '00000000-0000-4000-8000-000000000600',
  designation: null,
  joiningDate: '2026-11-01',
};

async function refusalOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof EmployeeRequestError) {
      return error.reason;
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

// ---------------------------------------------------------------------------
// SQL shape
// ---------------------------------------------------------------------------

describe('SQL', () => {
  it('lists by the context organization, sorted by name, at most 500, and never reads the password hash', () => {
    expect(LIST_EMPLOYEES_SQL).toContain('WHERE e.organization_id = $1 ORDER BY lower(e.full_name), e.employee_id LIMIT 500');
    for (const sql of [LIST_EMPLOYEES_SQL, EMPLOYEE_VIEW_SQL, LOCK_TARGET_SQL]) {
      expect(sql).not.toContain('password_hash');
    }
  });

  it('writes only fixed columns: the password hash only in the user INSERT; users are updated only by name or status', () => {
    const all = [...NAMES.keys()];
    expect(all.filter((sql) => sql.includes('password_hash'))).toEqual([INSERT_USER_SQL]);
    expect(all.some((sql) => /\bDELETE\b/i.test(sql))).toBe(false);
    expect(UPDATE_USER_NAME_SQL).toBe('UPDATE public.users SET full_name = $3 WHERE organization_id = $1 AND user_id = $2');
    expect(DEACTIVATE_USER_SQL).toBe("UPDATE public.users SET status = 'inactive' WHERE organization_id = $1 AND user_id = $2");
    // PATCH can change exactly these five employee columns, never role, email, code, status or links to users.
    const setClause = UPDATE_EMPLOYEE_SQL.slice(UPDATE_EMPLOYEE_SQL.indexOf(' SET ') + 5, UPDATE_EMPLOYEE_SQL.indexOf(' WHERE '));
    const assigned = [...setClause.matchAll(/(?:^|, )([a-z_]+) = CASE/g)].map((match) => match[1]);
    expect(assigned).toEqual(['full_name', 'department_id', 'manager_employee_id', 'designation', 'joining_date']);
  });

  it('every statement after the lock is limited to the context organization ($1)', () => {
    for (const sql of NAMES.keys()) {
      if (sql === LOCK_SQL || sql === ROLE_ID_SQL) {
        continue; // the lock key and the global roles table
      }
      if (sql.startsWith('INSERT')) {
        expect(sql).toMatch(/^INSERT INTO public\.[a-z_]+ \(organization_id, .* VALUES \(\$1, /);
      } else {
        expect(sql).toContain('organization_id = $1');
      }
    }
  });
});

// ---------------------------------------------------------------------------
// listEmployees
// ---------------------------------------------------------------------------

describe('listEmployees', () => {
  it('lists in the authenticated tenant transaction and maps the rows', async () => {
    const employees = await service.listEmployees(CONTEXT);

    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual(CONTEXT);
    expect(paramsOf('list')).toEqual([ORG]);
    expect(employees).toEqual([VIEW]);
  });

  it('marks administrators and the caller as not manageable; employees without a login stay manageable', async () => {
    answers['list'] = [
      { ...VIEW_ROW, employee_id: '00000000-0000-4000-8000-000000000001', role_code: 'COMPANY_ADMIN' },
      { ...VIEW_ROW, employee_id: '00000000-0000-4000-8000-000000000002', user_id: CALLER },
      { ...VIEW_ROW, employee_id: '00000000-0000-4000-8000-000000000003', role_code: 'MANAGER' },
      { ...VIEW_ROW, employee_id: '00000000-0000-4000-8000-000000000004', user_id: null, email: null, account_status: null, role_code: null },
      { ...VIEW_ROW, employee_id: '00000000-0000-4000-8000-000000000005', department_id: null, department_name: null, manager_employee_id: null, manager_full_name: null },
    ];

    const employees = await service.listEmployees(CONTEXT);

    expect(employees.map((employee) => [employee.employeeId, employee.manageable])).toEqual([
      ['00000000-0000-4000-8000-000000000001', false],
      ['00000000-0000-4000-8000-000000000002', false],
      ['00000000-0000-4000-8000-000000000003', true],
      ['00000000-0000-4000-8000-000000000004', true],
      ['00000000-0000-4000-8000-000000000005', true],
    ]);
    expect(employees[3]).toMatchObject({ email: null, roleCode: null, accountStatus: null });
    expect(employees[4]).toMatchObject({ department: null, manager: null });
  });

  it.each([
    ['an unknown employment status', { employment_status: 'deleted' }],
    ['a numeric id', { employee_id: 601 }],
    ['a Date object as joining date', { joining_date: new Date('2026-11-01') }],
    ['a department id without a name', { department_name: null }],
    ['a manager id without a name', { manager_full_name: null }],
    ['an unknown account status', { account_status: 'locked' }],
  ])('fails closed on a row with %s', async (_label, change) => {
    answers['list'] = [{ ...VIEW_ROW, ...change }];

    await expect(service.listEmployees(CONTEXT)).rejects.toBeInstanceOf(UnexpectedEmployeeDataError);
  });
});

// ---------------------------------------------------------------------------
// createEmployee
// ---------------------------------------------------------------------------

describe('createEmployee', () => {
  it('hashes first, then: lock, role, department, manager, identifiers, limit, user, employee, view; and commits', async () => {
    const employee = await service.createEmployee(CONTEXT, NEW_EMPLOYEE);

    expect(employee).toEqual(VIEW);
    expect(mocks.hashPassword).toHaveBeenCalledWith(PASSWORD);
    expect(mocks.hashPassword.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.withTenantTransaction.mock.invocationCallOrder[0] ?? 0,
    );
    expect(names()).toEqual(['lock', 'role', 'department', 'manager', 'identifiers', 'limit', 'insertUser', 'insertEmployee', 'view']);
    expect(paramsOf('limit')).toEqual([ORG]);
    expect(paramsOf('lock')).toEqual([`employees.write:${ORG}`]);
    expect(paramsOf('role')).toEqual(['EMPLOYEE']);
    expect(paramsOf('department')).toEqual([ORG, '12']);
    expect(paramsOf('manager')).toEqual([ORG, '00000000-0000-4000-8000-000000000600']);
    expect(paramsOf('identifiers')).toEqual([ORG, 'fake.employee@example.test', 'FAKE-EMP-001']);
    expect(paramsOf('insertUser')).toEqual([ORG, '4', 'Fake Employee', 'fake.employee@example.test', FAKE_HASH]);
    expect(paramsOf('insertEmployee')).toEqual([ORG, '501', 'FAKE-EMP-001', 'Fake Employee', '12', '00000000-0000-4000-8000-000000000600', null, '2026-11-01']);
    expect(JSON.stringify(statements)).not.toContain(PASSWORD);
    expect(outcome).toEqual({ committed: true, rolledBack: false });
  });

  it('creates a MANAGER with the MANAGER role and skips the department and manager checks when none are given', async () => {
    await service.createEmployee(CONTEXT, { ...NEW_EMPLOYEE, roleCode: 'MANAGER', departmentId: null, managerEmployeeId: null });

    expect(paramsOf('role')).toEqual(['MANAGER']);
    expect(names()).toEqual(['lock', 'role', 'identifiers', 'limit', 'insertUser', 'insertEmployee', 'view']);
    expect(paramsOf('insertEmployee')?.slice(4, 6)).toEqual([null, null]);
  });

  const refusals: [string, string, Answer, string][] = [
    ['an inactive, unknown or other-organization department', 'department', [], 'invalid_department'],
    ['a manager who is not an active MANAGER of this organization', 'manager', [], 'invalid_manager'],
    ['an email or employee code that is already used (in either table)', 'identifiers', [{ taken: true }], 'duplicate'],
  ];

  it.each(refusals)('refuses %s, rolls back and inserts nothing', async (_label, name, answer, reason) => {
    answers[name] = answer;

    await expect(refusalOf(service.createEmployee(CONTEXT, NEW_EMPLOYEE))).resolves.toBe(reason);
    expect(names()).not.toContain('insertUser');
    expect(outcome).toEqual({ committed: false, rolledBack: true });
  });

  it.each([
    ['a duplicate key at the user insert', 'insertUser', '23505', 'duplicate'],
    ['a duplicate key at the employee insert (after the user insert)', 'insertEmployee', '23505', 'duplicate'],
    ['a foreign-key failure', 'insertEmployee', '23503', 'invalid_reference'],
  ])('turns %s into a refusal, and the whole transaction rolls back', async (_label, name, code, reason) => {
    answers[name] = pgError(code);

    await expect(refusalOf(service.createEmployee(CONTEXT, NEW_EMPLOYEE))).resolves.toBe(reason);
    expect(outcome).toEqual({ committed: false, rolledBack: true });
  });

  describe('plan limit on employees', () => {
    it.each([
      ['below the limit', { max_employees: 5, active_employees: '4' }],
      ['unlimited (max_employees is NULL), however many are active', { max_employees: null, active_employees: '100000' }],
    ])('creates the employee when the organization is %s', async (_label, row) => {
      answers['limit'] = [row];

      await expect(service.createEmployee(CONTEXT, NEW_EMPLOYEE)).resolves.toEqual(VIEW);
      expect(names()).toContain('insertEmployee');
      expect(outcome).toEqual({ committed: true, rolledBack: false });
    });

    it.each([
      ['exactly at the limit', { max_employees: 5, active_employees: '5' }],
      ['over the limit (the limit was lowered below the headcount)', { max_employees: 3, active_employees: '7' }],
      ['a limit of 0', { max_employees: 0, active_employees: '0' }],
    ])('refuses a new employee %s: rolled back, nothing inserted, and nothing else changed', async (_label, row) => {
      answers['limit'] = [row];

      await expect(refusalOf(service.createEmployee(CONTEXT, NEW_EMPLOYEE))).resolves.toBe('limit_reached');
      expect(names()).not.toContain('insertUser');
      expect(names()).not.toContain('insertEmployee');
      expect(outcome).toEqual({ committed: false, rolledBack: true });
    });

    it('is checked after the organization lock and the input checks, in the same transaction as the insert', async () => {
      answers['limit'] = [{ max_employees: 9, active_employees: '1' }];

      await service.createEmployee(CONTEXT, NEW_EMPLOYEE);

      const order = names();
      expect(order.indexOf('lock')).toBeLessThan(order.indexOf('limit'));
      expect(order.indexOf('identifiers')).toBeLessThan(order.indexOf('limit'));
      expect(order.indexOf('limit')).toBeLessThan(order.indexOf('insertUser'));
      expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(1);
    });

    it('reports an input problem (duplicate) before the limit', async () => {
      answers['identifiers'] = [{ taken: true }];
      answers['limit'] = [{ max_employees: 1, active_employees: '1' }];

      await expect(refusalOf(service.createEmployee(CONTEXT, NEW_EMPLOYEE))).resolves.toBe('duplicate');
    });

    it.each([
      ['a non-numeric limit', [{ max_employees: 'many', active_employees: '1' }]],
      ['a negative limit', [{ max_employees: -1, active_employees: '1' }]],
      ['a missing count', [{ max_employees: 5 }]],
      ['two subscription rows', [{ max_employees: 5, active_employees: '1' }, { max_employees: 5, active_employees: '1' }]],
    ])('fails closed (unexpected data, nothing inserted) on %s', async (_label, rows) => {
      answers['limit'] = rows;

      await expect(service.createEmployee(CONTEXT, NEW_EMPLOYEE)).rejects.toBeInstanceOf(UnexpectedEmployeeDataError);
      expect(names()).not.toContain('insertUser');
      expect(outcome.rolledBack).toBe(true);
    });

    it('a failing limit query fails the request and inserts nothing', async () => {
      answers['limit'] = pgError('08006');

      await expect(service.createEmployee(CONTEXT, NEW_EMPLOYEE)).rejects.toThrow('fake database error 08006');
      expect(names()).not.toContain('insertUser');
    });

    it('editing an employee does not consult the limit', async () => {
      answers['limit'] = [{ max_employees: 0, active_employees: '9' }];

      await service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', { designation: 'Fake lead' });

      expect(names()).not.toContain('limit');
    });
  });

  it('a missing role row is unexpected data (answered as unavailable), not a refusal', async () => {
    answers['role'] = [];

    await expect(service.createEmployee(CONTEXT, NEW_EMPLOYEE)).rejects.toBeInstanceOf(UnexpectedEmployeeDataError);
    expect(outcome.rolledBack).toBe(true);
  });

  it('a hashing failure stops before any database access', async () => {
    mocks.hashPassword.mockRejectedValue(new Error('fake hashing failure'));

    await expect(service.createEmployee(CONTEXT, NEW_EMPLOYEE)).rejects.toThrow('fake hashing failure');
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
  });

  it('passes other database errors on unchanged', async () => {
    const failure = pgError('08006');
    answers['insertUser'] = failure;

    await expect(service.createEmployee(CONTEXT, NEW_EMPLOYEE)).rejects.toBe(failure);
  });
});

// ---------------------------------------------------------------------------
// updateEmployee
// ---------------------------------------------------------------------------

describe('updateEmployee', () => {
  it('updates only the given fields with static SQL, keeps the login name in sync, and commits', async () => {
    const employee = await service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', { fullName: 'Fake Renamed' });

    expect(employee).toEqual(VIEW);
    expect(names()).toEqual(['lock', 'target', 'updateEmployee', 'updateUserName', 'view']);
    expect(paramsOf('target')).toEqual([ORG, '00000000-0000-4000-8000-000000000601']);
    expect(paramsOf('updateEmployee')).toEqual([ORG, '00000000-0000-4000-8000-000000000601', true, 'Fake Renamed', false, null, false, null, false, null, false, null]);
    expect(paramsOf('updateUserName')).toEqual([ORG, '501', 'Fake Renamed']);
    expect(outcome.committed).toBe(true);
  });

  it('clears the department and manager with null, without checking them', async () => {
    await service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', { departmentId: null, managerEmployeeId: null });

    expect(names()).toEqual(['lock', 'target', 'updateEmployee', 'view']);
    expect(paramsOf('updateEmployee')).toEqual([ORG, '00000000-0000-4000-8000-000000000601', false, null, true, null, true, null, false, null, false, null]);
  });

  it('checks a new department and a new manager, including the reporting chain', async () => {
    await service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', { departmentId: '13', managerEmployeeId: '00000000-0000-4000-8000-000000000600', designation: 'Fake Lead', joiningDate: '2026-01-15' });

    expect(names()).toEqual(['lock', 'target', 'department', 'manager', 'chain', 'updateEmployee', 'view']);
    expect(paramsOf('chain')).toEqual([ORG, '00000000-0000-4000-8000-000000000600', '00000000-0000-4000-8000-000000000601']);
    expect(paramsOf('updateEmployee')).toEqual([ORG, '00000000-0000-4000-8000-000000000601', false, null, true, '13', true, '00000000-0000-4000-8000-000000000600', true, 'Fake Lead', true, '2026-01-15']);
  });

  it('does not touch the user name when the name is unchanged or the employee has no login', async () => {
    await service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', { designation: 'Fake Lead' });
    expect(names()).not.toContain('updateUserName');

    statements = [];
    answers['target'] = [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: null, employment_status: 'active', role_code: null }];
    await service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', { fullName: 'Fake Renamed' });
    expect(names()).not.toContain('updateUserName');
  });

  const refusals: [string, Partial<Record<string, Answer>>, Record<string, unknown>, string][] = [
    ['an unknown or other-organization employee', { target: [] }, { fullName: 'X' }, 'not_found'],
    [
      'an administrator record',
      { target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: '501', employment_status: 'active', role_code: 'COMPANY_ADMIN' }] },
      { fullName: 'X' },
      'not_manageable',
    ],
    [
      "the caller's own record",
      { target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: CALLER, employment_status: 'active', role_code: 'MANAGER' }] },
      { fullName: 'X' },
      'not_manageable',
    ],
    [
      'an inactive employee',
      { target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: '501', employment_status: 'inactive', role_code: 'EMPLOYEE' }] },
      { fullName: 'X' },
      'inactive',
    ],
    ['an unavailable department', { department: [] }, { departmentId: '99' }, 'invalid_department'],
    ['themselves as manager', {}, { managerEmployeeId: '00000000-0000-4000-8000-000000000601' }, 'invalid_manager'],
    ['a manager who is not an active MANAGER', { manager: [] }, { managerEmployeeId: '00000000-0000-4000-8000-000000000600' }, 'invalid_manager'],
    ['a manager that would create a reporting cycle', { chain: [{ blocked: true }] }, { managerEmployeeId: '00000000-0000-4000-8000-000000000600' }, 'invalid_manager'],
  ];

  it.each(refusals)('refuses %s, rolls back and updates nothing', async (_label, changedAnswers, changes, reason) => {
    Object.assign(answers, changedAnswers);

    await expect(refusalOf(service.updateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601', changes))).resolves.toBe(reason);
    expect(names()).not.toContain('updateEmployee');
    expect(names()).not.toContain('updateUserName');
    expect(outcome).toEqual({ committed: false, rolledBack: true });
  });
});

// ---------------------------------------------------------------------------
// deactivateEmployee
// ---------------------------------------------------------------------------

describe('deactivateEmployee', () => {
  it('sets the employee AND the login inactive in one transaction', async () => {
    answers['view'] = [{ ...VIEW_ROW, employment_status: 'inactive', account_status: 'inactive' }];

    const employee = await service.deactivateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601');

    expect(employee).toMatchObject({ employmentStatus: 'inactive', accountStatus: 'inactive' });
    expect(names()).toEqual(['lock', 'target', 'reports', 'deactivateEmployee', 'deactivateUser', 'view']);
    expect(paramsOf('reports')).toEqual([ORG, '00000000-0000-4000-8000-000000000601']);
    expect(paramsOf('deactivateEmployee')).toEqual([ORG, '00000000-0000-4000-8000-000000000601']);
    expect(paramsOf('deactivateUser')).toEqual([ORG, '501']);
    expect(outcome.committed).toBe(true);
  });

  it('deactivates an employee without a login without touching users', async () => {
    answers['target'] = [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: null, employment_status: 'active', role_code: null }];

    await service.deactivateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601');

    expect(names()).not.toContain('deactivateUser');
  });

  it.each([
    ['an unknown employee', { target: [] }, 'not_found'],
    ['an administrator', { target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: '501', employment_status: 'active', role_code: 'COMPANY_ADMIN' }] }, 'not_manageable'],
    ['the caller themselves', { target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: CALLER, employment_status: 'active', role_code: 'MANAGER' }] }, 'not_manageable'],
    ['an already inactive employee', { target: [{ employee_id: '00000000-0000-4000-8000-000000000601', user_id: '501', employment_status: 'inactive', role_code: 'EMPLOYEE' }] }, 'already_inactive'],
    ['a manager who still has active direct reports', { reports: [{ has_reports: true }] }, 'has_reports'],
  ])('refuses %s and changes nothing', async (_label, changedAnswers, reason) => {
    Object.assign(answers, changedAnswers);

    await expect(refusalOf(service.deactivateEmployee(CONTEXT, '00000000-0000-4000-8000-000000000601'))).resolves.toBe(reason);
    expect(names()).not.toContain('deactivateEmployee');
    expect(names()).not.toContain('deactivateUser');
    expect(outcome).toEqual({ committed: false, rolledBack: true });
  });
});
