/**
 * Endpoint tests for the employees API (Day 2, C7):
 *   GET /api/employees, POST /api/employees, PATCH /api/employees/:employeeId,
 *   PATCH /api/employees/:employeeId/deactivate.
 *
 * The real Express app runs, with the real authentication, tenant and role middleware, request
 * validation and central error handler. Fakes: the token verification, the database module (it
 * answers only the authentication re-check) and the employees service functions (their real
 * error class is kept); the service itself is covered by employees.service.test.ts.
 * No database, network or .env access. All identities, passwords and values are fabricated.
 */
import request from 'supertest';
import type { Test } from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyTenantAccessToken: vi.fn(),
  withTenantTransaction: vi.fn(),
  prepareLoginService: vi.fn(),
  listEmployees: vi.fn(),
  createEmployee: vi.fn(),
  updateEmployee: vi.fn(),
  deactivateEmployee: vi.fn(),
}));

vi.mock('../../src/modules/auth/token.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/token.service.js')>()),
  verifyTenantAccessToken: mocks.verifyTenantAccessToken,
}));
vi.mock('../../src/database/connection.js', () => ({
  withTenantTransaction: mocks.withTenantTransaction,
  queryLoginAccountRows: vi.fn(),
  DatabaseConfigurationError: class DatabaseConfigurationError extends Error {},
}));
vi.mock('../../src/modules/auth/login.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/login.service.js')>()),
  prepareLoginService: mocks.prepareLoginService,
}));
vi.mock('../../src/modules/employees/employees.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/employees/employees.service.js')>()),
  listEmployees: mocks.listEmployees,
  createEmployee: mocks.createEmployee,
  updateEmployee: mocks.updateEmployee,
  deactivateEmployee: mocks.deactivateEmployee,
}));

type AppModule = typeof import('../../src/app.js');
type ServiceModule = typeof import('../../src/modules/employees/employees.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');
let appModule: AppModule;
let service: ServiceModule;
let loggerModule: LoggerModule;

// ---------------------------------------------------------------------------
// Fabricated values
// ---------------------------------------------------------------------------

const AUTH_HEADER = 'Bearer fakeheader.fakepayload.fake-signature_c7';
const ORGANIZATION_ID = 'org_fake_c7';
const CALLER = '4242';
const CLAIMS = {
  userId: CALLER,
  organizationId: ORGANIZATION_ID,
  roleCode: 'COMPANY_ADMIN',
  tokenId: '9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_900,
};
const PASSWORD = 'FAKE-route-employee-password-01';
const EMPLOYEE = {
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
const VALID_BODY = {
  fullName: '  Fake Employee  ',
  email: '  Fake.Employee@Example.TEST ',
  employeeCode: 'FAKE-EMP-001',
  password: PASSWORD,
  roleCode: 'EMPLOYEE',
  departmentId: '12',
  managerEmployeeId: '00000000-0000-4000-8000-000000000600',
  joiningDate: '2026-11-01',
};

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

let accountRole = 'COMPANY_ADMIN';

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0c7a',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-employees-test',
    S3_BUCKET: 'fake-bucket',
    S3_ENDPOINT: '',
    S3_ACCESS_KEY: '',
    S3_SECRET_KEY: '',
    DB_PLATFORM_USER: 'fake_platform_user',
    DB_PLATFORM_PASSWORD: 'FAKE-platform-password',
    REDIS_PASSWORD: '',
  };
  for (const [name, value] of Object.entries(fabricatedEnvironment)) {
    vi.stubEnv(name, value);
  }
  mocks.prepareLoginService.mockResolvedValue(undefined);
  loggerModule = await import('../../src/common/logger.js');
  service = await import('../../src/modules/employees/employees.service.js');
  appModule = await import('../../src/app.js');
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  accountRole = 'COMPANY_ADMIN';
  mocks.prepareLoginService.mockResolvedValue(undefined);
  mocks.verifyTenantAccessToken.mockResolvedValue(CLAIMS);
  mocks.withTenantTransaction.mockImplementation(async (_context: unknown, work: (client: unknown) => Promise<unknown>) =>
    work({
      query: async () => ({
        rows: [{ user_status: 'active', role_code: accountRole, organization_status: 'active', employment_status: null }],
      }),
    }),
  );
  mocks.listEmployees.mockResolvedValue([EMPLOYEE]);
  mocks.createEmployee.mockResolvedValue(EMPLOYEE);
  mocks.updateEmployee.mockResolvedValue(EMPLOYEE);
  mocks.deactivateEmployee.mockResolvedValue({ ...EMPLOYEE, employmentStatus: 'inactive', accountStatus: 'inactive' });
  for (const method of LOG_METHODS) {
    vi.spyOn(loggerModule.logger, method).mockImplementation(() => undefined);
  }
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const app = () => appModule.app;
const serviceCalls = (): number =>
  mocks.listEmployees.mock.calls.length +
  mocks.createEmployee.mock.calls.length +
  mocks.updateEmployee.mock.calls.length +
  mocks.deactivateEmployee.mock.calls.length;

/** Adds the Authorization header unless the token is null. */
const withAuth = (test: Test, header: string | null): Test => (header === null ? test : test.set('Authorization', header));

const ROUTES: [string, (header: string | null) => Test][] = [
  ['GET /api/employees', (header) => withAuth(request(app()).get('/api/employees'), header)],
  ['POST /api/employees', (header) => withAuth(request(app()).post('/api/employees'), header).send(VALID_BODY)],
  ['PATCH /api/employees/00000000-0000-4000-8000-000000000601', (header) => withAuth(request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601'), header).send({ fullName: 'Fake' })],
  ['PATCH /api/employees/00000000-0000-4000-8000-000000000601/deactivate', (header) => withAuth(request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601/deactivate'), header)],
];

function loggedText(): string {
  const calls: unknown[] = [];
  for (const method of LOG_METHODS) {
    calls.push(...vi.mocked(loggerModule.logger[method]).mock.calls);
  }
  for (const method of CONSOLE_METHODS) {
    calls.push(...vi.mocked(console[method]).mock.calls);
  }
  return JSON.stringify(calls);
}

// ---------------------------------------------------------------------------
// Access control (every route)
// ---------------------------------------------------------------------------

describe('access control', () => {
  it.each(ROUTES)('%s: 401 without a token, no-store, no service call', async (_label, call) => {
    const res = await call(null);

    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(serviceCalls()).toBe(0);
  });

  it.each(ROUTES.flatMap(([label, call]) => [['EMPLOYEE', label, call], ['MANAGER', label, call]] as const))(
    '%s: 403 on %s, no service call',
    async (role, _label, call) => {
      accountRole = role;

      const res = await call(AUTH_HEADER);

      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'FORBIDDEN' });
      expect(serviceCalls()).toBe(0);
    },
  );

  it('400 when the client names an organization, in the body or as a header', async () => {
    const inBody = await request(app())
      .post('/api/employees')
      .set('Authorization', AUTH_HEADER)
      .send({ ...VALID_BODY, organizationId: 'org_other' });
    const inHeader = await request(app())
      .patch('/api/employees/00000000-0000-4000-8000-000000000601')
      .set('Authorization', AUTH_HEADER)
      .set('X-Organization-Id', 'org_other')
      .send({ fullName: 'Fake' });

    for (const res of [inBody, inHeader]) {
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ message: 'The request must not specify an organization.' });
    }
    expect(serviceCalls()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// GET /api/employees
// ---------------------------------------------------------------------------

describe('GET /api/employees', () => {
  it('200 with the employees of the token organization', async () => {
    const res = await request(app()).get('/api/employees').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ employees: [EMPLOYEE] });
    expect(mocks.listEmployees).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID, userId: CALLER });
  });

  it('503 with a fixed message when the database fails', async () => {
    mocks.listEmployees.mockRejectedValue(Object.assign(new Error('fake: relation public.employees'), { code: '08006' }));

    const res = await request(app()).get('/api/employees').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/relation|public\./);
  });
});

// ---------------------------------------------------------------------------
// POST /api/employees
// ---------------------------------------------------------------------------

describe('POST /api/employees', () => {
  it('201: passes normalized input to the service and never returns or logs the password', async () => {
    const res = await request(app()).post('/api/employees').set('Authorization', AUTH_HEADER).send(VALID_BODY);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ employee: EMPLOYEE });
    expect(mocks.createEmployee).toHaveBeenCalledWith(
      { organizationId: ORGANIZATION_ID, userId: CALLER },
      {
        fullName: 'Fake Employee',
        email: 'fake.employee@example.test',
        employeeCode: 'FAKE-EMP-001',
        password: PASSWORD,
        roleCode: 'EMPLOYEE',
        departmentId: '12',
        managerEmployeeId: '00000000-0000-4000-8000-000000000600',
        designation: null,
        joiningDate: '2026-11-01',
      },
    );
    expect(JSON.stringify(res.body)).not.toMatch(/password|argon2/i);
    expect(loggedText()).not.toContain(PASSWORD);
  });

  it('201 for a MANAGER without department, manager, designation or joining date (all stored as null)', async () => {
    const res = await request(app())
      .post('/api/employees')
      .set('Authorization', AUTH_HEADER)
      .send({ fullName: 'Fake Manager', email: 'fake.manager@example.test', employeeCode: 'FAKE-MGR-001', password: PASSWORD, roleCode: 'MANAGER' });

    expect(res.status).toBe(201);
    expect(mocks.createEmployee.mock.calls[0]?.[1]).toMatchObject({
      roleCode: 'MANAGER',
      departmentId: null,
      managerEmployeeId: null,
      designation: null,
      joiningDate: null,
    });
  });

  const omit = (key: keyof typeof VALID_BODY) => Object.fromEntries(Object.entries(VALID_BODY).filter(([name]) => name !== key));

  it.each([
    ['no full name', omit('fullName')],
    ['no email', omit('email')],
    ['no employee code', omit('employeeCode')],
    ['no password', omit('password')],
    ['no role', omit('roleCode')],
    ['a blank full name', { ...VALID_BODY, fullName: '   ' }],
    ['a 151-character full name', { ...VALID_BODY, fullName: 'N'.repeat(151) }],
    ['an email without @', { ...VALID_BODY, email: 'fake.example.test' }],
    ['an email with two @', { ...VALID_BODY, email: 'fake@one@example.test' }],
    ['an email with a space', { ...VALID_BODY, email: 'fake employee@example.test' }],
    ['an email with non-ASCII letters', { ...VALID_BODY, email: 'fäke@example.test' }],
    ['an email over 255 characters', { ...VALID_BODY, email: `${'a'.repeat(250)}@example.test` }],
    ['an employee code with a space', { ...VALID_BODY, employeeCode: 'FAKE EMP 1' }],
    ['a 51-character employee code', { ...VALID_BODY, employeeCode: 'C'.repeat(51) }],
    ['an 11-character password', { ...VALID_BODY, password: 'F'.repeat(11) }],
    ['a password over 1024 bytes', { ...VALID_BODY, password: 'F'.repeat(1025) }],
    ['the COMPANY_ADMIN role', { ...VALID_BODY, roleCode: 'COMPANY_ADMIN' }],
    ['the SUPER_ADMIN role', { ...VALID_BODY, roleCode: 'SUPER_ADMIN' }],
    ['a lower-case role', { ...VALID_BODY, roleCode: 'employee' }],
    ['a numeric department id', { ...VALID_BODY, departmentId: 12 }],
    ['a zero department id', { ...VALID_BODY, departmentId: '0' }],
    ['a negative manager id', { ...VALID_BODY, managerEmployeeId: '-5' }],
    ['a numeric manager id (the old BIGINT form)', { ...VALID_BODY, managerEmployeeId: '600' }],
    ['a manager id with a leading zero', { ...VALID_BODY, managerEmployeeId: '0600' }],
    ['an impossible joining date', { ...VALID_BODY, joiningDate: '2026-02-30' }],
    ['a joining date in another format', { ...VALID_BODY, joiningDate: '01/11/2026' }],
    ['a joining date before 1900', { ...VALID_BODY, joiningDate: '1899-12-31' }],
    ['a blank designation', { ...VALID_BODY, designation: '  ' }],
    ['a 101-character designation', { ...VALID_BODY, designation: 'D'.repeat(101) }],
    ['a role id instead of a role code', { ...VALID_BODY, roleId: '1' }],
    ['a status', { ...VALID_BODY, status: 'active' }],
    ['a password hash', { ...VALID_BODY, passwordHash: '$argon2id$fake' }],
    ['a user id', { ...VALID_BODY, userId: '1' }],
    ['an array body', [VALID_BODY]],
  ])('400 for %s, with a fixed message and no service call', async (_label, body) => {
    const res = await request(app()).post('/api/employees').set('Authorization', AUTH_HEADER).send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', message: 'The employee details are not valid.' });
    expect(mocks.createEmployee).not.toHaveBeenCalled();
    expect(loggedText()).not.toContain(PASSWORD);
  });

  it.each([
    ['duplicate', 409, 'CONFLICT', 'An employee with this email or employee code already exists.'],
    ['invalid_department', 422, 'UNPROCESSABLE_ENTITY', 'The selected department is not available.'],
    ['invalid_manager', 422, 'UNPROCESSABLE_ENTITY', 'The selected manager is not available.'],
    ['invalid_reference', 422, 'UNPROCESSABLE_ENTITY', 'The selected department or manager is not available.'],
    ['limit_reached', 409, 'LIMIT_EXCEEDED', "Your plan's employee limit has been reached. Please contact your platform administrator."],
  ] as const)('maps the refusal %s to %i %s', async (reason, status, code, message) => {
    mocks.createEmployee.mockRejectedValue(new service.EmployeeRequestError(reason));

    const res = await request(app()).post('/api/employees').set('Authorization', AUTH_HEADER).send(VALID_BODY);

    expect(res.status).toBe(status);
    expect(res.body.error).toMatchObject({ code, message });
  });

  it('503 for any other failure (for example the database or hashing)', async () => {
    mocks.createEmployee.mockRejectedValue(new Error('fake failure with FAKE-route-employee-password-01'));

    const res = await request(app()).post('/api/employees').set('Authorization', AUTH_HEADER).send(VALID_BODY);

    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);
    expect(loggedText()).not.toContain(PASSWORD);
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/employees/:employeeId
// ---------------------------------------------------------------------------

describe('PATCH /api/employees/:employeeId', () => {
  it('200: passes only the keys that were sent, keeping "absent" and "null" apart', async () => {
    const res = await request(app())
      .patch('/api/employees/00000000-0000-4000-8000-000000000601')
      .set('Authorization', AUTH_HEADER)
      .send({ fullName: '  Fake Renamed ', departmentId: null });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ employee: EMPLOYEE });
    expect(mocks.updateEmployee).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID, userId: CALLER }, '00000000-0000-4000-8000-000000000601', {
      fullName: 'Fake Renamed',
      departmentId: null,
    });
  });

  it.each(['abc', '0', '601', '0601', '-5', '9223372036854775808', '1.5', '00000000-0000-4000-8000-00000000060', '{00000000-0000-4000-8000-000000000601}', '00000000000040008000000000000601', '00000000-0000-4000-8000-00000000060g'])('404 for the malformed id %s, without a service call', async (id) => {
    const res = await request(app()).patch(`/api/employees/${id}`).set('Authorization', AUTH_HEADER).send({ fullName: 'Fake' });

    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'The employee was not found.' });
    expect(mocks.updateEmployee).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty body', {}],
    ['a role change', { roleCode: 'MANAGER' }],
    ['an email change', { email: 'new@example.test' }],
    ['an employee code change', { employeeCode: 'NEW-1' }],
    ['a password change', { password: PASSWORD }],
    ['a status change', { employmentStatus: 'inactive' }],
    ['a null full name', { fullName: null }],
    ['an invalid manager id', { managerEmployeeId: 'x' }],
  ])('400 for %s, without a service call', async (_label, body) => {
    const res = await request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601').set('Authorization', AUTH_HEADER).send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.updateEmployee).not.toHaveBeenCalled();
  });

  it.each([
    ['not_found', 404, 'The employee was not found.'],
    ['not_manageable', 403, 'This employee cannot be changed here.'],
    ['inactive', 409, 'This employee is inactive.'],
    ['invalid_manager', 422, 'The selected manager is not available.'],
    ['invalid_department', 422, 'The selected department is not available.'],
  ] as const)('maps the refusal %s to %i', async (reason, status, message) => {
    mocks.updateEmployee.mockRejectedValue(new service.EmployeeRequestError(reason));

    const res = await request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601').set('Authorization', AUTH_HEADER).send({ managerEmployeeId: '00000000-0000-4000-8000-000000000600' });

    expect(res.status).toBe(status);
    expect(res.body.error).toMatchObject({ message });
  });
});

// ---------------------------------------------------------------------------
// PATCH /api/employees/:employeeId/deactivate
// ---------------------------------------------------------------------------

describe('PATCH /api/employees/:employeeId/deactivate', () => {
  it('200 with no body or an empty object; the response shows the inactive status', async () => {
    for (const send of [undefined, {}]) {
      const pending = request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601/deactivate').set('Authorization', AUTH_HEADER);
      const res = await (send === undefined ? pending : pending.send(send));
      expect(res.status).toBe(200);
      expect(res.body.employee).toMatchObject({ employmentStatus: 'inactive', accountStatus: 'inactive' });
    }
    expect(mocks.deactivateEmployee).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID, userId: CALLER }, '00000000-0000-4000-8000-000000000601');
  });

  it('400 for a body with fields, 404 for a malformed id; no service call', async () => {
    const withFields = await request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601/deactivate').set('Authorization', AUTH_HEADER).send({ reason: 'x' });
    const malformed = await request(app()).patch('/api/employees/abc/deactivate').set('Authorization', AUTH_HEADER);

    expect(withFields.status).toBe(400);
    expect(malformed.status).toBe(404);
    expect(mocks.deactivateEmployee).not.toHaveBeenCalled();
  });

  it.each([
    ['not_found', 404, 'The employee was not found.'],
    ['not_manageable', 403, 'This employee cannot be changed here.'],
    ['already_inactive', 409, 'This employee is already inactive.'],
    ['has_reports', 409, "Reassign this manager's team members before deactivating."],
  ] as const)('maps the refusal %s to %i', async (reason, status, message) => {
    mocks.deactivateEmployee.mockRejectedValue(new service.EmployeeRequestError(reason));

    const res = await request(app()).patch('/api/employees/00000000-0000-4000-8000-000000000601/deactivate').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(status);
    expect(res.body.error).toMatchObject({ message });
  });

  it('there is no DELETE route', async () => {
    const res = await request(app()).delete('/api/employees/00000000-0000-4000-8000-000000000601').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(404);
    expect(serviceCalls()).toBe(0);
  });
});
