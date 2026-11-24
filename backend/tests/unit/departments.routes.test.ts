/**
 * Endpoint tests for the departments API (Day 2, C6): GET and POST /api/departments.
 *
 * The real Express app runs, with the real authentication, tenant and role middleware, the
 * request validation and the central error handler. Only the token verification and the database
 * module are fakes: the fake database answers the authentication re-check (ACCOUNT_STATE query)
 * with an account of the role under test, and the departments queries with fabricated rows.
 * No database, network or .env access: fabricated environment values are set with vi.stubEnv
 * before any module is loaded. All identities and values are fabricated.
 */
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyTenantAccessToken: vi.fn(),
  withTenantTransaction: vi.fn(),
  query: vi.fn(),
  prepareLoginService: vi.fn(),
}));

vi.mock('../../src/modules/auth/token.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/token.service.js')>()),
  verifyTenantAccessToken: mocks.verifyTenantAccessToken,
}));
// A complete fake: the real module creates its logger at import time and opens pools lazily.
vi.mock('../../src/database/connection.js', () => ({
  withTenantTransaction: mocks.withTenantTransaction,
  queryLoginAccountRows: vi.fn(),
  DatabaseConfigurationError: class DatabaseConfigurationError extends Error {},
}));
vi.mock('../../src/modules/auth/login.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/login.service.js')>()),
  prepareLoginService: mocks.prepareLoginService,
}));

type AppModule = typeof import('../../src/app.js');
type ServiceModule = typeof import('../../src/modules/departments/departments.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');
let appModule: AppModule;
let service: ServiceModule;
let loggerModule: LoggerModule;

// ---------------------------------------------------------------------------
// Fabricated values
// ---------------------------------------------------------------------------

const TOKEN = 'fakeheader.fakepayload.fake-signature_c6';
const AUTH_HEADER = `Bearer ${TOKEN}`;
const ORGANIZATION_ID = 'org_fake_c6';
const CLAIMS = {
  userId: '4242',
  organizationId: ORGANIZATION_ID,
  roleCode: 'COMPANY_ADMIN',
  tokenId: '6a1f0c2e-4b7d-4e9a-8c3b-1d2e3f4a5b6c',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_900,
};
const CREATED_AT = new Date('2026-11-24T10:00:00.000Z');
const ROW = { department_id: '12', department_name: 'Fake Sales Team', description: null, status: 'active', created_at: CREATED_AT };
const DEPARTMENT = { departmentId: '12', name: 'Fake Sales Team', description: null, status: 'active', createdAt: '2026-11-24T10:00:00.000Z' };
const PATH = '/api/departments';

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** What the fake database returns; reset before every test. */
const db: {
  role: string;
  listRows: unknown[];
  insertError: unknown;
  listError: unknown;
} = { role: 'COMPANY_ADMIN', listRows: [], insertError: undefined, listError: undefined };

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0c6a',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-departments-test',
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
  service = await import('../../src/modules/departments/departments.service.js');
  appModule = await import('../../src/app.js');
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  db.role = 'COMPANY_ADMIN';
  db.listRows = [];
  db.insertError = undefined;
  db.listError = undefined;
  mocks.prepareLoginService.mockResolvedValue(undefined);
  mocks.verifyTenantAccessToken.mockResolvedValue(CLAIMS);
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
  mocks.query.mockImplementation(async (sql: string, params: readonly unknown[]) => {
    if (sql.includes('AS user_status')) {
      return {
        rows: [{ user_status: 'active', role_code: db.role, organization_status: 'active', employment_status: null }],
      };
    }
    if (sql === service.LIST_DEPARTMENTS_SQL) {
      if (db.listError !== undefined) {
        throw db.listError;
      }
      return { rows: db.listRows };
    }
    if (sql === service.INSERT_DEPARTMENT_SQL) {
      if (db.insertError !== undefined) {
        throw db.insertError;
      }
      return { rows: [{ ...ROW, department_name: params[1], description: params[2] }] };
    }
    throw new Error('unexpected SQL in test');
  });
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

const departmentQueries = (): unknown[][] =>
  mocks.query.mock.calls.filter(([sql]) => sql === service.LIST_DEPARTMENTS_SQL || sql === service.INSERT_DEPARTMENT_SQL);

// ---------------------------------------------------------------------------
// Authentication and authorization
// ---------------------------------------------------------------------------

describe('access control', () => {
  it('401 without a token, with no-store, and no department query', async () => {
    const res = await request(appModule.app).get(PATH);

    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(departmentQueries()).toEqual([]);
  });

  it.each(['EMPLOYEE', 'MANAGER'])('403 for %s on GET and POST, and no department query', async (role) => {
    db.role = role;

    const list = await request(appModule.app).get(PATH).set('Authorization', AUTH_HEADER);
    const create = await request(appModule.app).post(PATH).set('Authorization', AUTH_HEADER).send({ name: 'Fake Team' });

    for (const res of [list, create]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'FORBIDDEN', message: 'You do not have permission to perform this action.' });
    }
    expect(departmentQueries()).toEqual([]);
  });

  it('uses the role from the database, not from the token', async () => {
    mocks.verifyTenantAccessToken.mockResolvedValue({ ...CLAIMS, roleCode: 'COMPANY_ADMIN' });
    db.role = 'EMPLOYEE';

    const res = await request(appModule.app).get(PATH).set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(403);
  });

  it('400 when the client names an organization (body or header), and nothing is inserted', async () => {
    const inBody = await request(appModule.app)
      .post(PATH)
      .set('Authorization', AUTH_HEADER)
      .send({ name: 'Fake Team', organizationId: 'org_other' });
    const inHeader = await request(appModule.app)
      .post(PATH)
      .set('Authorization', AUTH_HEADER)
      .set('X-Organization-Id', 'org_other')
      .send({ name: 'Fake Team' });

    for (const res of [inBody, inHeader]) {
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ message: 'The request must not specify an organization.' });
    }
    expect(departmentQueries()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// GET /api/departments
// ---------------------------------------------------------------------------

describe('GET /api/departments', () => {
  it('200 with the departments of the token organization only', async () => {
    db.listRows = [ROW];

    const res = await request(appModule.app).get(PATH).set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ departments: [DEPARTMENT] });
    expect(res.headers['cache-control']).toBe('no-store');
    const [listCall] = departmentQueries();
    expect(listCall?.[1]).toEqual([ORGANIZATION_ID]);
    // Both transactions (the authentication re-check and the list) use the token's tenant only.
    const contexts = mocks.withTenantTransaction.mock.calls.map(([context]) => context);
    expect(contexts).toHaveLength(2);
    for (const context of contexts) {
      expect(context).toEqual({ organizationId: ORGANIZATION_ID, userId: '4242' });
    }
  });

  it('200 with an empty list', async () => {
    const res = await request(appModule.app).get(PATH).set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ departments: [] });
  });

  it('503 with a fixed message when the database fails, without internal details', async () => {
    db.listError = Object.assign(new Error('fake failure: relation public.departments, password=FAKE'), { code: '08006' });

    const res = await request(appModule.app).get(PATH).set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(JSON.stringify(res.body)).not.toMatch(/relation|password|public\./);
  });
});

// ---------------------------------------------------------------------------
// POST /api/departments
// ---------------------------------------------------------------------------

describe('POST /api/departments', () => {
  it('201 with the new department; the organization comes from the token, text is trimmed', async () => {
    const res = await request(appModule.app)
      .post(PATH)
      .set('Authorization', AUTH_HEADER)
      .send({ name: '  Fake Sales Team  ', description: '  Fake description  ' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ department: { ...DEPARTMENT, description: 'Fake description' } });
    const [insertCall] = departmentQueries();
    expect(insertCall?.[1]).toEqual([ORGANIZATION_ID, 'Fake Sales Team', 'Fake description']);
    expect(JSON.stringify(res.body)).not.toContain(ORGANIZATION_ID);
  });

  it('201 without a description (stored as null), and with an explicit null', async () => {
    for (const body of [{ name: 'Fake Team' }, { name: 'Fake Team', description: null }]) {
      mocks.query.mockClear();
      const res = await request(appModule.app).post(PATH).set('Authorization', AUTH_HEADER).send(body);
      expect(res.status).toBe(201);
      expect(departmentQueries()[0]?.[1]).toEqual([ORGANIZATION_ID, 'Fake Team', null]);
    }
  });

  it.each([
    ['an empty object', {}],
    ['an empty name', { name: '' }],
    ['a blank name', { name: '   ' }],
    ['a 151-character name', { name: 'N'.repeat(151) }],
    ['a numeric name', { name: 5 }],
    ['a name with a control character', { name: 'Fake\u0007Team' }],
    ['a blank description', { name: 'Fake Team', description: '   ' }],
    ['a 501-character description', { name: 'Fake Team', description: 'D'.repeat(501) }],
    ['an unknown field', { name: 'Fake Team', status: 'inactive' }],
    ['an array body', [{ name: 'Fake Team' }]],
  ])('400 for %s, with a fixed message and no insert', async (_label, body) => {
    const res = await request(appModule.app).post(PATH).set('Authorization', AUTH_HEADER).send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', message: 'The department details are not valid.' });
    expect(departmentQueries()).toEqual([]);
  });

  it('400 for a body that is not JSON', async () => {
    const res = await request(appModule.app)
      .post(PATH)
      .set('Authorization', AUTH_HEADER)
      .set('Content-Type', 'text/plain')
      .send('name=Fake Team');

    expect(res.status).toBe(400);
    expect(departmentQueries()).toEqual([]);
  });

  it('accepts 150-character names and 500-character descriptions', async () => {
    const res = await request(appModule.app)
      .post(PATH)
      .set('Authorization', AUTH_HEADER)
      .send({ name: 'N'.repeat(150), description: 'D'.repeat(500) });

    expect(res.status).toBe(201);
  });

  it('409 when a department with the same name already exists (any letter case)', async () => {
    db.insertError = Object.assign(new Error('fake duplicate key value violates unique constraint'), { code: '23505' });

    const res = await request(appModule.app).post(PATH).set('Authorization', AUTH_HEADER).send({ name: 'FAKE SALES TEAM' });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CONFLICT', message: 'A department with this name already exists.' });
    expect(JSON.stringify(res.body)).not.toMatch(/duplicate key|constraint/);
  });

  it('503 when the database fails for any other reason', async () => {
    db.insertError = Object.assign(new Error('fake connection lost'), { code: '08006' });

    const res = await request(appModule.app).post(PATH).set('Authorization', AUTH_HEADER).send({ name: 'Fake Team' });

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});
