/**
 * Day 2 Task 1: real PostgreSQL verification of C6 (departments) and C7 (employees) on the
 * SCRATCH database (ai_call_m1_scratch), in the Rizz Tech organization (h2h001).
 *
 * THIS TEST WRITES TO THE DATABASE. Run it only with the owner's separate database approval.
 *
 * Safety:
 * - Runs ONLY when switched on with AICIP_DAY2_DB_WRITE_TESTS=h2h001 (the value must name the
 *   target organization). A normal `npm test` skips this whole file and opens no connection.
 * - RESUME (owner-approved C-1/C-2, 2026-11-25): the first full run stopped at I1 because of a
 *   test-code defect (it compared employee ids with department ids). With AICIP_DAY2_DB_RESUME=I1
 *   instead, ONLY P1, P2, P3R, I1, I2, F1 and F2 are registered: nothing is created, edited or
 *   deactivated. P3R reads the records the first run left and stops unless they are exactly in
 *   their final state. The only write attempts are three cross-tenant requests against
 *   D2V-EMP-01 that must be refused (404, 404, 422). Setting both switches is refused.
 * - Refuses to run (before any connection) unless the configuration is exactly the scratch
 *   setup: DB_NAME ai_call_m1_scratch, a local DB_HOST, DB_PORT 5432, DB_APP_USER m1s_app, and
 *   NODE_ENV not production. The database itself then confirms ai_call_m1_scratch / m1s_app.
 * - SINGLE USE: before any write it stops if a "D2V" department or employee already exists.
 * - Every step stops the run if an earlier step failed, so no write follows an unexpected result.
 * - Writes ONLY through the real API, ONLY in h2h001, ONLY these records (owner-approved plan
 *   T1-A..T1-E): departments "D2V Test Department A/B"; employees with logins D2V-MGR-01,
 *   D2V-MGR-02 (MANAGER), D2V-EMP-01, D2V-EMP-02 (EMPLOYEE); edits of D2V-EMP-01; deactivation
 *   of D2V-EMP-02 only. Never deletes anything (the app has no delete).
 * - The Rizz Tech COMPANY_ADMIN (user_id 23, from the B2 evidence) is never changed: the test
 *   signs its requests with a token from the backend's own token service (as the Y4 test does);
 *   the admin's password is never used. The role is re-read from the database on every request.
 * - The Y4 organizations are used READ-ONLY: "Y4 Test Company Admin A" signs in (fabricated Y4
 *   test password) to prove it cannot see or change Rizz Tech records. No Y4 request can write:
 *   it only lists, or targets a Rizz Tech id that its organization cannot see (404).
 * - Passwords of the D2V logins are random, created in memory for this run and never printed;
 *   afterwards nobody knows them. No password or token may appear in any log entry.
 * - The configuration comes from backend/.env, loaded by `node --env-file=.env`; nothing from
 *   it is printed. The pool is limited to 1 connection (the scratch app login allows 2), so the
 *   backend dev server must be stopped while this runs.
 */
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const FULL_RUN = process.env.AICIP_DAY2_DB_WRITE_TESTS === 'h2h001';
/** Resume after the 2026-11-25 run stopped at I1: runs only P1, P2, P3R, I1, I2, F1 and F2. */
const RESUME_RUN = process.env.AICIP_DAY2_DB_RESUME === 'I1';
const ENABLED = FULL_RUN || RESUME_RUN;

// ---------------------------------------------------------------------------
// Fixed values
// ---------------------------------------------------------------------------

const RIZZ_ORG = 'h2h001';
const RIZZ_CODE = 'h2h2026';
const RIZZ_NAME = 'Rizz Tech';
/** The first COMPANY_ADMIN created by B2 (evidence/C4/b2-admin-verify-2026-11-24.txt). */
const RIZZ_ADMIN_USER_ID = '23';

const Y4_CODE_A = 'Y4-TEST-A';
const Y4_ORG_A = 'y4_test_org_a';
const Y4_ADMIN_EMAIL = 'y4.admin@example.test';
/** FABRICATED; valid only for the Y4 fixtures (same value as tests/integration/auth.integration.test.ts). */
const Y4_TEST_PASSWORD = 'Y4-Scratch-Test-Only-2026!';

const DEPT_A = { name: 'D2V Test Department A', description: 'Day 2 verification test record' };
const DEPT_B = { name: 'D2V Test Department B', description: null };

const M1 = { fullName: 'D2V Test Manager One', email: 'd2v.manager1@example.test', employeeCode: 'D2V-MGR-01' };
const M2 = { fullName: 'D2V Test Manager Two', email: 'd2v.manager2@example.test', employeeCode: 'D2V-MGR-02' };
const E1 = { fullName: 'D2V Test Employee One', email: 'd2v.employee1@example.test', employeeCode: 'D2V-EMP-01' };
const E2 = { fullName: 'D2V Test Employee Two', email: 'd2v.employee2@example.test', employeeCode: 'D2V-EMP-02' };
const E1_NEW_NAME = 'D2V Test Employee One Updated';

/** A valid id that does not exist (largest BIGINT). */
const UNKNOWN_ID = '9223372036854775807'; // a department id that does not exist (BIGINT)
const UNKNOWN_EMPLOYEE_ID = '00000000-0000-4000-8000-00000000ffff'; // an employee id (UUID) that does not exist

const LOGIN = '/api/auth/login';
const ME = '/api/auth/me';
const DEPARTMENTS = '/api/departments';
const EMPLOYEES = '/api/employees';
const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

/** Random password for one D2V login: 24 characters, kept in memory only. */
const randomPassword = (): string => randomBytes(18).toString('base64url');
const PASSWORDS = { m1: randomPassword(), m2: randomPassword(), e1: randomPassword(), e2: randomPassword() };

// ---------------------------------------------------------------------------
// Module handles and run state
// ---------------------------------------------------------------------------

type AppModule = typeof import('../../src/app.js');
type ConnectionModule = typeof import('../../src/database/connection.js');
type TokenModule = typeof import('../../src/modules/auth/token.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');

let appModule: AppModule;
let connection: ConnectionModule | undefined;
let tokens: TokenModule;
let loggerModule: LoggerModule;

/** Secrets seen during the run; none may ever appear in a log entry. */
const secrets: string[] = [...Object.values(PASSWORDS), Y4_TEST_PASSWORD];

let adminToken = '';
let baseline = { departments: 0, employees: 0 };
const ids = { deptA: '', deptB: '', m1: '', m2: '', e1: '', e2: '' };
const loginTokens = { e1: '', m1: '', e2: '' };

/** Set when any step fails: every later step then stops before sending anything. */
let halted = false;

/** Which run a step belongs to. A step outside the current run is not registered at all. */
type StepScope = 'full-only' | 'resume-only' | 'both';

/** Registers one step; a failure halts the rest of the run (no write follows an unexpected result). */
function register(scope: StepScope, name: string, body: () => Promise<void>, timeout: number): void {
  const inThisRun = RESUME_RUN ? scope !== 'full-only' : scope !== 'resume-only';
  if (!inThisRun) {
    return;
  }
  it(name, { timeout }, async () => {
    if (halted) {
      throw new Error('Not run: an earlier step failed, so the run was stopped.');
    }
    try {
      await body();
    } catch (error: unknown) {
      halted = true;
      throw error;
    }
  });
}

/** Full single-use run only: every creating, editing and deactivating step. */
function step(name: string, body: () => Promise<void>, timeout = 30_000): void {
  register('full-only', name, body, timeout);
}

/** Both runs: the read-only checks and the cross-tenant checks. */
function sharedStep(name: string, body: () => Promise<void>, timeout = 30_000): void {
  register('both', name, body, timeout);
}

/** Resume run only. */
function resumeStep(name: string, body: () => Promise<void>, timeout = 30_000): void {
  register('resume-only', name, body, timeout);
}

function assertScratchTarget(): void {
  const host = (process.env.DB_HOST ?? '').trim() || 'localhost';
  const port = (process.env.DB_PORT ?? '').trim() || '5432';
  const problems: string[] = [];
  if (process.env.DB_NAME !== 'ai_call_m1_scratch') {
    problems.push('DB_NAME must be ai_call_m1_scratch');
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    problems.push('DB_HOST must be local');
  }
  if (port !== '5432') {
    problems.push('DB_PORT must be 5432');
  }
  if (process.env.DB_APP_USER !== 'm1s_app') {
    problems.push('DB_APP_USER must be m1s_app');
  }
  if (process.env.NODE_ENV === 'production') {
    problems.push('NODE_ENV must not be production');
  }
  if (FULL_RUN && RESUME_RUN) {
    problems.push('set only one of AICIP_DAY2_DB_WRITE_TESTS and AICIP_DAY2_DB_RESUME');
  }
  if (problems.length > 0) {
    throw new Error(`Refusing to run the Day 2 database test: ${problems.join('; ')}.`);
  }
}

// ---------------------------------------------------------------------------
// Request helpers (a fresh app per request, as in the Y4 test)
// ---------------------------------------------------------------------------

const app = () => appModule.createApp();
const bearer = (token: string) => `Bearer ${token}`;

async function tokenFor(userId: string, organizationId: string, roleCode: string): Promise<string> {
  const issued = await tokens.createTenantAccessToken({ userId, organizationId, roleCode });
  secrets.push(issued.token);
  return issued.token;
}

async function signIn(organizationCode: string, loginIdentifier: string, password: string) {
  const res = await request(app()).post(LOGIN).send({ organizationCode, loginIdentifier, password });
  if (typeof res.body?.accessToken === 'string') {
    secrets.push(res.body.accessToken);
  }
  return res;
}

const get = (path: string, token: string) => request(app()).get(path).set('Authorization', bearer(token));
const post = (path: string, token: string, body: unknown) =>
  request(app()).post(path).set('Authorization', bearer(token)).send(body as object);
const patch = (path: string, token: string, body?: unknown) => {
  const req = request(app()).patch(path).set('Authorization', bearer(token));
  return body === undefined ? req : req.send(body as object);
};

interface EmployeeRow {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  email: string | null;
  roleCode: string | null;
  accountStatus: string | null;
  employmentStatus: string;
  designation: string | null;
  joiningDate: string | null;
  department: { departmentId: string; name: string } | null;
  manager: { employeeId: string; fullName: string } | null;
  manageable: boolean;
}
interface DepartmentRow {
  departmentId: string;
  name: string;
  description: string | null;
  status: string;
}

async function listEmployees(token: string): Promise<EmployeeRow[]> {
  const res = await get(EMPLOYEES, token);
  expect(res.status).toBe(200);
  return res.body.employees as EmployeeRow[];
}
async function listDepartments(token: string): Promise<DepartmentRow[]> {
  const res = await get(DEPARTMENTS, token);
  expect(res.status).toBe(200);
  return res.body.departments as DepartmentRow[];
}
async function employee(id: string): Promise<EmployeeRow> {
  const found = (await listEmployees(adminToken)).find((row) => row.employeeId === id);
  expect(found).toBeDefined();
  return found!;
}

/** Expects one error answer in the standard envelope. */
function expectError(res: request.Response, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(res.body?.error?.code).toBe(code);
}

const isD2vDepartment = (row: DepartmentRow) => row.name.toUpperCase().startsWith('D2V');
const isD2vEmployee = (row: EmployeeRow) =>
  row.employeeCode.toUpperCase().startsWith('D2V') || (row.email ?? '').startsWith('d2v.');
const isY4Employee = (row: EmployeeRow) =>
  row.employeeCode.toUpperCase().startsWith('Y4') || row.fullName.startsWith('Y4 ') || (row.email ?? '').startsWith('y4.');

const newEmployeeBody = (
  person: { fullName: string; email: string; employeeCode: string },
  password: string,
  roleCode: 'EMPLOYEE' | 'MANAGER',
  extra: Record<string, unknown> = {},
) => ({ ...person, password, roleCode, ...extra });

/** A complete, valid create body for refused-attempt probes (each probe changes one field). */
const probe = (changes: Record<string, unknown>) => ({
  fullName: 'D2V Refused Probe',
  email: 'd2v.probe@example.test',
  employeeCode: 'D2V-PROBE-01',
  password: randomPassword(),
  roleCode: 'EMPLOYEE',
  ...changes,
});

// ---------------------------------------------------------------------------
// The run (steps run in order; a failure stops all later steps)
// ---------------------------------------------------------------------------

const SUITE_TITLE = RESUME_RUN
  ? 'Day 2 C6/C7 RESUME from I1 on the scratch database (creates, edits and deactivates nothing)'
  : 'Day 2 C6/C7 on the scratch database (WRITES to h2h001)';

describe.skipIf(!ENABLED)(SUITE_TITLE, () => {
  beforeAll(async () => {
    assertScratchTarget();
    vi.stubEnv('DB_POOL_MAX', '1');
    loggerModule = await import('../../src/common/logger.js');
    connection = await import('../../src/database/connection.js');
    tokens = await import('../../src/modules/auth/token.service.js');
    appModule = await import('../../src/app.js');
  });

  afterAll(async () => {
    await connection?.closeDatabasePools();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    for (const method of LOG_METHODS) {
      vi.spyOn(loggerModule.logger, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    const calls: unknown[] = [];
    for (const method of LOG_METHODS) {
      calls.push(...vi.mocked(loggerModule.logger[method]).mock.calls);
    }
    const logged = JSON.stringify(calls);
    for (const secret of secrets) {
      expect(logged).not.toContain(secret);
    }
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // P: preflight (read-only). Any failure here stops the run before any write.
  // -------------------------------------------------------------------------

  sharedStep('P1 the database is ai_call_m1_scratch and the login is m1s_app', async () => {
    const target = await connection!.withTenantTransaction(
      { organizationId: RIZZ_ORG, userId: RIZZ_ADMIN_USER_ID },
      async (client) => {
        const result = await client.query('SELECT pg_catalog.current_database() AS db, session_user AS login');
        return result.rows[0];
      },
    );
    expect(target).toEqual({ db: 'ai_call_m1_scratch', login: 'm1s_app' });
  });

  sharedStep('P2 the token for user 23 is the active Rizz Tech COMPANY_ADMIN (role read from the database)', async () => {
    adminToken = await tokenFor(RIZZ_ADMIN_USER_ID, RIZZ_ORG, 'COMPANY_ADMIN');
    const res = await get(ME, adminToken);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      userId: RIZZ_ADMIN_USER_ID,
      organizationId: RIZZ_ORG,
      roleCode: 'COMPANY_ADMIN',
      organizationName: RIZZ_NAME,
    });
  });

  step('P3 single use: no D2V department or employee exists yet; Rizz Tech lists contain no Y4 records', async () => {
    const departments = await listDepartments(adminToken);
    const employees = await listEmployees(adminToken);
    expect(departments.filter(isD2vDepartment)).toEqual([]);
    expect(employees.filter(isD2vEmployee)).toEqual([]);
    expect(employees.filter(isY4Employee)).toEqual([]);
    baseline = { departments: departments.length, employees: employees.length };
  });

  resumeStep('P3R resume (read-only): exactly the D2V records of the 2026-11-25 run exist, in their final state', async () => {
    const departments = await listDepartments(adminToken);
    const employees = await listEmployees(adminToken);
    const d2vDepartments = departments.filter(isD2vDepartment);
    const d2vEmployees = employees.filter(isD2vEmployee);
    // Same baseline as the first run (its P3 and snapshot S0): Rizz Tech had no other departments
    // or employees, so every record listed now must be one of the D2V records.
    expect(d2vDepartments).toHaveLength(2);
    expect(d2vEmployees).toHaveLength(4);
    expect(departments).toHaveLength(2);
    expect(employees).toHaveLength(4);
    baseline = { departments: 0, employees: 0 };

    const one = <T>(rows: T[]): T => {
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };
    const deptA = one(d2vDepartments.filter((row) => row.name === DEPT_A.name));
    const deptB = one(d2vDepartments.filter((row) => row.name === DEPT_B.name));
    expect(deptA).toMatchObject({ description: DEPT_A.description, status: 'active' });
    expect(deptB).toMatchObject({ description: null, status: 'active' });
    ids.deptA = deptA.departmentId;
    ids.deptB = deptB.departmentId;

    const byCode = (code: string): EmployeeRow => one(d2vEmployees.filter((row) => row.employeeCode === code));
    const m1 = byCode(M1.employeeCode);
    const m2 = byCode(M2.employeeCode);
    const e1 = byCode(E1.employeeCode);
    const e2 = byCode(E2.employeeCode);
    ids.m1 = m1.employeeId;
    ids.m2 = m2.employeeId;
    ids.e1 = e1.employeeId;
    ids.e2 = e2.employeeId;

    // The state the first run left after X5 (the same as snapshot S1).
    expect(m1).toMatchObject({
      fullName: M1.fullName,
      email: M1.email,
      roleCode: 'MANAGER',
      employmentStatus: 'active',
      accountStatus: 'active',
      department: { departmentId: ids.deptA },
      manager: null,
    });
    expect(m2).toMatchObject({
      fullName: M2.fullName,
      email: M2.email,
      roleCode: 'MANAGER',
      employmentStatus: 'active',
      accountStatus: 'active',
      department: { departmentId: ids.deptA },
      manager: { employeeId: ids.m1 },
    });
    expect(e1).toMatchObject({
      fullName: E1_NEW_NAME,
      email: E1.email,
      roleCode: 'EMPLOYEE',
      employmentStatus: 'active',
      accountStatus: 'active',
      designation: null,
      joiningDate: '2026-11-24',
      department: { departmentId: ids.deptB },
      manager: { employeeId: ids.m1 },
    });
    expect(e2).toMatchObject({
      fullName: E2.fullName,
      email: E2.email,
      roleCode: 'EMPLOYEE',
      employmentStatus: 'inactive',
      accountStatus: 'inactive',
      department: null,
      manager: null,
    });
  });

  // -------------------------------------------------------------------------
  // T: tenant context chosen by the client is refused (before any database work)
  // -------------------------------------------------------------------------

  step('T1 refuses an organization named in the body, the query or the X-Organization-Id header (400)', async () => {
    expectError(await post(DEPARTMENTS, adminToken, { name: 'D2V Refused Probe', organizationId: Y4_ORG_A }), 400, 'BAD_REQUEST');
    expectError(
      await request(app()).get(DEPARTMENTS).query({ organizationId: Y4_ORG_A }).set('Authorization', bearer(adminToken)),
      400,
      'BAD_REQUEST',
    );
    expectError(
      await request(app()).get(EMPLOYEES).set('Authorization', bearer(adminToken)).set('X-Organization-Id', Y4_ORG_A),
      400,
      'BAD_REQUEST',
    );
  });

  step('T2 refuses the admin token when it names a Y4 organization (401) and a missing token (401)', async () => {
    const wrongOrganization = await tokenFor(RIZZ_ADMIN_USER_ID, Y4_ORG_A, 'COMPANY_ADMIN');
    expectError(await get(DEPARTMENTS, wrongOrganization), 401, 'UNAUTHORIZED');
    expectError(await request(app()).get(EMPLOYEES), 401, 'UNAUTHORIZED');
  });

  // -------------------------------------------------------------------------
  // D: departments (C6)
  // -------------------------------------------------------------------------

  step('D1 creates "D2V Test Department A" (201)', async () => {
    const res = await post(DEPARTMENTS, adminToken, DEPT_A);
    expect(res.status).toBe(201);
    expect(res.body.department).toMatchObject({ name: DEPT_A.name, description: DEPT_A.description, status: 'active' });
    expect(res.body.department).not.toHaveProperty('organizationId');
    ids.deptA = res.body.department.departmentId;
  });

  step('D2 creates "D2V Test Department B" without a description (201)', async () => {
    const res = await post(DEPARTMENTS, adminToken, DEPT_B);
    expect(res.status).toBe(201);
    expect(res.body.department).toMatchObject({ name: DEPT_B.name, description: null, status: 'active' });
    ids.deptB = res.body.department.departmentId;
  });

  step('D3 lists both new departments exactly once', async () => {
    const departments = await listDepartments(adminToken);
    expect(departments.length).toBe(baseline.departments + 2);
    expect(departments.filter(isD2vDepartment).map((row) => row.departmentId).sort()).toEqual([ids.deptA, ids.deptB].sort());
  });

  step('D4 refuses a duplicate name in other letter case (409)', async () => {
    expectError(await post(DEPARTMENTS, adminToken, { name: 'd2v test department a' }), 409, 'CONFLICT');
  });

  step('D5 refuses invalid department details (400)', async () => {
    const invalid: unknown[] = [
      {},
      { name: '' },
      { name: '   ' },
      { name: `D2V ${'x'.repeat(150)}` },
      { name: 'D2V Refused Probe', description: '' },
      { name: 'D2V Refused Probe', description: 'x'.repeat(501) },
      { name: 'D2V Refused Probe', status: 'inactive' },
      { name: 42 },
    ];
    for (const body of invalid) {
      expectError(await post(DEPARTMENTS, adminToken, body), 400, 'BAD_REQUEST');
    }
  });

  step('D6 the refused attempts created nothing (still exactly the 2 new departments)', async () => {
    const departments = await listDepartments(adminToken);
    expect(departments.length).toBe(baseline.departments + 2);
  });

  // -------------------------------------------------------------------------
  // E: employees (C7) - create
  // -------------------------------------------------------------------------

  step('E1 creates manager D2V-MGR-01 in department A (201)', async () => {
    const res = await post(EMPLOYEES, adminToken, newEmployeeBody(M1, PASSWORDS.m1, 'MANAGER', { departmentId: ids.deptA }));
    expect(res.status).toBe(201);
    expect(res.body.employee).toMatchObject({
      employeeCode: M1.employeeCode,
      fullName: M1.fullName,
      email: M1.email,
      roleCode: 'MANAGER',
      accountStatus: 'active',
      employmentStatus: 'active',
      department: { departmentId: ids.deptA, name: DEPT_A.name },
      manager: null,
      manageable: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('$argon2');
    expect(JSON.stringify(res.body)).not.toContain(PASSWORDS.m1);
    ids.m1 = res.body.employee.employeeId;
  });

  step('E2 creates manager D2V-MGR-02 reporting to D2V-MGR-01 (201)', async () => {
    const res = await post(
      EMPLOYEES,
      adminToken,
      newEmployeeBody(M2, PASSWORDS.m2, 'MANAGER', { departmentId: ids.deptA, managerEmployeeId: ids.m1 }),
    );
    expect(res.status).toBe(201);
    expect(res.body.employee).toMatchObject({ roleCode: 'MANAGER', manager: { employeeId: ids.m1, fullName: M1.fullName } });
    ids.m2 = res.body.employee.employeeId;
  });

  step('E3 creates employee D2V-EMP-01 with department, manager, designation and joining date (201)', async () => {
    const res = await post(
      EMPLOYEES,
      adminToken,
      newEmployeeBody(E1, PASSWORDS.e1, 'EMPLOYEE', {
        departmentId: ids.deptA,
        managerEmployeeId: ids.m1,
        designation: 'Test Agent',
        joiningDate: '2026-11-24',
      }),
    );
    expect(res.status).toBe(201);
    expect(res.body.employee).toMatchObject({
      employeeCode: E1.employeeCode,
      email: E1.email,
      roleCode: 'EMPLOYEE',
      accountStatus: 'active',
      employmentStatus: 'active',
      designation: 'Test Agent',
      joiningDate: '2026-11-24',
      department: { departmentId: ids.deptA },
      manager: { employeeId: ids.m1 },
    });
    ids.e1 = res.body.employee.employeeId;
  });

  step('E4 creates employee D2V-EMP-02 without department or manager (201)', async () => {
    const res = await post(EMPLOYEES, adminToken, newEmployeeBody(E2, PASSWORDS.e2, 'EMPLOYEE'));
    expect(res.status).toBe(201);
    expect(res.body.employee).toMatchObject({
      employeeCode: E2.employeeCode,
      roleCode: 'EMPLOYEE',
      department: null,
      manager: null,
      designation: null,
      joiningDate: null,
    });
    ids.e2 = res.body.employee.employeeId;
  });

  step('E5 lists exactly the 4 new employees; the admin (no employee record) is not listed', async () => {
    const employees = await listEmployees(adminToken);
    expect(employees.length).toBe(baseline.employees + 4);
    expect(employees.filter(isD2vEmployee).map((row) => row.employeeCode).sort()).toEqual(
      ['D2V-EMP-01', 'D2V-EMP-02', 'D2V-MGR-01', 'D2V-MGR-02'],
    );
    expect(employees.some((row) => row.roleCode === 'COMPANY_ADMIN')).toBe(false);
  });

  step('E6 refuses invalid employee details (400)', async () => {
    const invalid: unknown[] = [
      {},
      probe({ password: 'short-11chr' }),
      probe({ email: 'not-an-email' }),
      probe({ email: 'two@@example.test' }),
      probe({ roleCode: 'COMPANY_ADMIN' }),
      probe({ roleCode: 'SUPER_ADMIN' }),
      probe({ employeeCode: 'D2V PROBE' }),
      probe({ employeeCode: 'D'.repeat(51) }),
      probe({ fullName: '' }),
      probe({ joiningDate: '2026-02-30' }),
      probe({ departmentId: 'abc' }),
      probe({ managerEmployeeId: '-1' }),
      probe({ status: 'active' }),
      probe({ passwordHash: 'x' }),
    ];
    for (const body of invalid) {
      expectError(await post(EMPLOYEES, adminToken, body), 400, 'BAD_REQUEST');
    }
  });

  step('E7 refuses duplicate email or employee code, in any letter case and across both identifiers (409)', async () => {
    const duplicates: unknown[] = [
      probe({ email: 'D2V.EMPLOYEE1@EXAMPLE.TEST' }),
      probe({ employeeCode: 'd2v-emp-01' }),
      probe({ employeeCode: E1.email }),
      probe({ email: 'd2v.mgr.code@example.test', employeeCode: 'D2V-MGR-02' }),
    ];
    for (const body of duplicates) {
      expectError(await post(EMPLOYEES, adminToken, body), 409, 'CONFLICT');
    }
  }, 60_000);

  step('E8 refuses an unknown department, an unknown manager and an EMPLOYEE as manager (422)', async () => {
    const unavailable: unknown[] = [
      probe({ departmentId: UNKNOWN_ID }),
      probe({ managerEmployeeId: UNKNOWN_EMPLOYEE_ID }),
      probe({ managerEmployeeId: ids.e2 }),
    ];
    for (const body of unavailable) {
      expectError(await post(EMPLOYEES, adminToken, body), 422, 'UNPROCESSABLE_ENTITY');
    }
  }, 60_000);

  step('E9 the refused attempts created nothing (still exactly the 4 new employees)', async () => {
    const employees = await listEmployees(adminToken);
    expect(employees.length).toBe(baseline.employees + 4);
    expect(employees.some((row) => row.employeeCode === 'D2V-PROBE-01')).toBe(false);
  });

  // -------------------------------------------------------------------------
  // U: employees (C7) - edit
  // -------------------------------------------------------------------------

  step('U1 edits D2V-EMP-01: name, designation and department (200); the login name follows', async () => {
    const res = await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, {
      fullName: E1_NEW_NAME,
      designation: 'Senior Test Agent',
      departmentId: ids.deptB,
    });
    expect(res.status).toBe(200);
    expect(res.body.employee).toMatchObject({
      employeeId: ids.e1,
      fullName: E1_NEW_NAME,
      designation: 'Senior Test Agent',
      department: { departmentId: ids.deptB, name: DEPT_B.name },
      manager: { employeeId: ids.m1 },
      joiningDate: '2026-11-24',
      employeeCode: E1.employeeCode,
      email: E1.email,
      roleCode: 'EMPLOYEE',
    });
  });

  step('U2 clears the designation of D2V-EMP-01 with null; other fields stay (200)', async () => {
    const res = await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, { designation: null });
    expect(res.status).toBe(200);
    expect(res.body.employee).toMatchObject({
      fullName: E1_NEW_NAME,
      designation: null,
      department: { departmentId: ids.deptB },
      manager: { employeeId: ids.m1 },
    });
  });

  step('U3 refuses invalid edits: empty, unknown or locked fields (400) and bad ids (404)', async () => {
    for (const body of [{}, { email: 'd2v.changed@example.test' }, { roleCode: 'MANAGER' }, { employeeCode: 'D2V-X' }, { password: randomPassword() }, { fullName: '' }]) {
      expectError(await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, body), 400, 'BAD_REQUEST');
    }
    expectError(await patch(`${EMPLOYEES}/abc`, adminToken, { designation: 'X' }), 404, 'NOT_FOUND');
    expectError(await patch(`${EMPLOYEES}/${UNKNOWN_EMPLOYEE_ID}`, adminToken, { designation: 'X' }), 404, 'NOT_FOUND');
  });

  step('U4 refuses unavailable managers and departments: self, an EMPLOYEE, a cycle, unknown ids (422)', async () => {
    expectError(await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, { managerEmployeeId: ids.e1 }), 422, 'UNPROCESSABLE_ENTITY');
    expectError(await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, { managerEmployeeId: ids.e2 }), 422, 'UNPROCESSABLE_ENTITY');
    // D2V-MGR-02 reports to D2V-MGR-01, so making MGR-02 the manager of MGR-01 would be a cycle.
    expectError(await patch(`${EMPLOYEES}/${ids.m1}`, adminToken, { managerEmployeeId: ids.m2 }), 422, 'UNPROCESSABLE_ENTITY');
    expectError(await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, { managerEmployeeId: UNKNOWN_EMPLOYEE_ID }), 422, 'UNPROCESSABLE_ENTITY');
    expectError(await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, { departmentId: UNKNOWN_ID }), 422, 'UNPROCESSABLE_ENTITY');
  });

  step('U5 the refused edits changed nothing', async () => {
    expect(await employee(ids.e1)).toMatchObject({
      fullName: E1_NEW_NAME,
      designation: null,
      department: { departmentId: ids.deptB },
      manager: { employeeId: ids.m1 },
      employmentStatus: 'active',
    });
    expect((await employee(ids.m1)).manager).toBeNull();
    expect((await employee(ids.m2)).manager).toMatchObject({ employeeId: ids.m1 });
  });

  // -------------------------------------------------------------------------
  // R: roles - real sign-ins of the new logins; non-admins are refused
  // -------------------------------------------------------------------------

  step('R1 D2V-EMP-01 signs in by e-mail and D2V-MGR-01 by employee code (organization code h2h2026)', async () => {
    const employeeLogin = await signIn(RIZZ_CODE, E1.email, PASSWORDS.e1);
    expect(employeeLogin.status).toBe(200);
    expect(employeeLogin.body.user).toMatchObject({ organizationId: RIZZ_ORG, roleCode: 'EMPLOYEE' });
    loginTokens.e1 = employeeLogin.body.accessToken;

    const managerLogin = await signIn(RIZZ_CODE, 'd2v-mgr-01', PASSWORDS.m1);
    expect(managerLogin.status).toBe(200);
    expect(managerLogin.body.user).toMatchObject({ organizationId: RIZZ_ORG, roleCode: 'MANAGER' });
    loginTokens.m1 = managerLogin.body.accessToken;

    const me = await get(ME, loginTokens.e1);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ roleCode: 'EMPLOYEE', fullName: E1_NEW_NAME, organizationName: RIZZ_NAME });
  });

  step('R2 an EMPLOYEE and a MANAGER are refused on every departments/employees route (403)', async () => {
    // Bodies are deliberately invalid or target unknown ids: even if authorization failed open,
    // none of these requests could create or change anything.
    for (const token of [loginTokens.e1, loginTokens.m1]) {
      expectError(await get(DEPARTMENTS, token), 403, 'FORBIDDEN');
      expectError(await post(DEPARTMENTS, token, {}), 403, 'FORBIDDEN');
      expectError(await get(EMPLOYEES, token), 403, 'FORBIDDEN');
      expectError(await post(EMPLOYEES, token, {}), 403, 'FORBIDDEN');
      expectError(await patch(`${EMPLOYEES}/${UNKNOWN_EMPLOYEE_ID}`, token, {}), 403, 'FORBIDDEN');
      expectError(await patch(`${EMPLOYEES}/${UNKNOWN_EMPLOYEE_ID}/deactivate`, token), 403, 'FORBIDDEN');
    }
  });

  step('R3 the role comes from the database: an EMPLOYEE token claiming COMPANY_ADMIN is still refused (403)', async () => {
    const me = await get(ME, loginTokens.e1);
    const forged = await tokenFor(me.body.user.userId, RIZZ_ORG, 'COMPANY_ADMIN');
    expectError(await get(EMPLOYEES, forged), 403, 'FORBIDDEN');
  });

  // -------------------------------------------------------------------------
  // X: deactivation (only D2V-EMP-02)
  // -------------------------------------------------------------------------

  step('X1 D2V-EMP-02 can sign in before deactivation', async () => {
    const res = await signIn(RIZZ_CODE, E2.email, PASSWORDS.e2);
    expect(res.status).toBe(200);
    loginTokens.e2 = res.body.accessToken;
  });

  step('X2 refuses to deactivate D2V-MGR-01 while people report to it (409), and a deactivate body (400)', async () => {
    expectError(await patch(`${EMPLOYEES}/${ids.m1}/deactivate`, adminToken), 409, 'CONFLICT');
    expectError(await patch(`${EMPLOYEES}/${ids.m1}/deactivate`, adminToken, { force: true }), 400, 'BAD_REQUEST');
    expect(await employee(ids.m1)).toMatchObject({ employmentStatus: 'active', accountStatus: 'active' });
  });

  step('X3 deactivates D2V-EMP-02: employee and login become inactive (200)', async () => {
    const res = await patch(`${EMPLOYEES}/${ids.e2}/deactivate`, adminToken);
    expect(res.status).toBe(200);
    expect(res.body.employee).toMatchObject({
      employeeId: ids.e2,
      employmentStatus: 'inactive',
      accountStatus: 'inactive',
    });
  });

  step('X4 refuses a second deactivation and any edit of the inactive employee (409)', async () => {
    expectError(await patch(`${EMPLOYEES}/${ids.e2}/deactivate`, adminToken), 409, 'CONFLICT');
    expectError(await patch(`${EMPLOYEES}/${ids.e2}`, adminToken, { designation: 'Should Not Save' }), 409, 'CONFLICT');
    expect((await employee(ids.e2)).designation).toBeNull();
  });

  step('X5 D2V-EMP-02 can no longer sign in, and its earlier token stops working (401)', async () => {
    const res = await signIn(RIZZ_CODE, E2.email, PASSWORDS.e2);
    expect(res.status).toBe(401);
    expect(res.body.accessToken).toBeUndefined();
    expectError(await get(ME, loginTokens.e2), 401, 'UNAUTHORIZED');
  });

  // -------------------------------------------------------------------------
  // I: tenant isolation against a Y4 organization (Y4 is only read)
  // -------------------------------------------------------------------------

  sharedStep('I1 Y4 Test Company Admin A sees none of the Rizz Tech records; cross-tenant changes are refused (404, 422)', async () => {
    const res = await signIn(Y4_CODE_A, Y4_ADMIN_EMAIL, Y4_TEST_PASSWORD);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ organizationId: Y4_ORG_A, roleCode: 'COMPANY_ADMIN' });
    const y4Token: string = res.body.accessToken;

    const rizzDepartmentIds = [ids.deptA, ids.deptB];
    const rizzEmployeeIds = [ids.m1, ids.m2, ids.e1, ids.e2];
    // No accidental pass: every id must be a real id set earlier in this run.
    expect([...rizzDepartmentIds, ...rizzEmployeeIds].every((id) => /^[1-9][0-9]*$/.test(id))).toBe(true);

    const departments = await listDepartments(y4Token);
    expect(departments.filter(isD2vDepartment)).toEqual([]);
    expect(departments.some((row) => rizzDepartmentIds.includes(row.departmentId))).toBe(false);

    const employees = await listEmployees(y4Token);
    expect(employees.filter(isD2vEmployee)).toEqual([]);
    // Employee ids are compared only with employee ids. Department ids come from a different
    // sequence, so the same number can exist in both tables (the cause of the 2026-11-25 failure).
    expect(employees.some((row) => rizzEmployeeIds.includes(row.employeeId))).toBe(false);
    // Positive check: Y4 Test Company Admin A sees only the Y4 fixture records.
    expect(employees.every(isY4Employee)).toBe(true);

    // Refused cross-tenant attempts on a Rizz Tech id: invisible to Y4, so 404, nothing changes.
    expectError(await patch(`${EMPLOYEES}/${ids.e1}`, y4Token, { designation: 'Cross Tenant' }), 404, 'NOT_FOUND');
    expectError(await patch(`${EMPLOYEES}/${ids.e1}/deactivate`, y4Token), 404, 'NOT_FOUND');

    // Foreign-tenant reference (C-2): the Rizz Tech admin cannot make a Y4 manager the manager of a
    // Rizz Tech employee. RLS hides the Y4 row and the composite foreign key would refuse it: 422.
    const y4Manager = employees.find((row) => row.roleCode === 'MANAGER' && row.employmentStatus === 'active');
    expect(y4Manager).toBeDefined();
    expectError(
      await patch(`${EMPLOYEES}/${ids.e1}`, adminToken, { managerEmployeeId: y4Manager!.employeeId }),
      422,
      'UNPROCESSABLE_ENTITY',
    );
  });

  sharedStep('I2 D2V-EMP-01 is unchanged after the cross-tenant attempts', async () => {
    expect(await employee(ids.e1)).toMatchObject({
      fullName: E1_NEW_NAME,
      designation: null,
      employmentStatus: 'active',
      accountStatus: 'active',
      department: { departmentId: ids.deptB },
      manager: { employeeId: ids.m1 },
    });
  });

  // -------------------------------------------------------------------------
  // F: final state
  // -------------------------------------------------------------------------

  sharedStep('F1 final Rizz Tech state is exactly the approved records', async () => {
    const departments = await listDepartments(adminToken);
    expect(departments.length).toBe(baseline.departments + 2);
    const employees = await listEmployees(adminToken);
    expect(employees.length).toBe(baseline.employees + 4);
    expect(employees.filter(isY4Employee)).toEqual([]);

    expect(await employee(ids.m1)).toMatchObject({ roleCode: 'MANAGER', employmentStatus: 'active', accountStatus: 'active', manager: null });
    expect(await employee(ids.m2)).toMatchObject({ roleCode: 'MANAGER', employmentStatus: 'active', manager: { employeeId: ids.m1 } });
    expect(await employee(ids.e1)).toMatchObject({
      fullName: E1_NEW_NAME,
      roleCode: 'EMPLOYEE',
      employmentStatus: 'active',
      designation: null,
      department: { departmentId: ids.deptB },
      manager: { employeeId: ids.m1 },
    });
    expect(await employee(ids.e2)).toMatchObject({ employmentStatus: 'inactive', accountStatus: 'inactive' });
  });

  sharedStep('F2 the Rizz Tech COMPANY_ADMIN is still active and still COMPANY_ADMIN', async () => {
    const res = await get(ME, adminToken);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ userId: RIZZ_ADMIN_USER_ID, organizationId: RIZZ_ORG, roleCode: 'COMPANY_ADMIN' });
  });
});
