/**
 * Endpoint tests for GET /api/dashboard/stats (Day 4, C15). The real Express app runs, with the real
 * authentication, tenant and role middleware and the central error handler; only the token
 * verification and the database module are fakes. No database, network or .env access.
 * All identities and values are fabricated.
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
type LoggerModule = typeof import('../../src/common/logger.js');
let appModule: AppModule;
let loggerModule: LoggerModule;

const AUTH_HEADER = 'Bearer fakeheader.fakepayload.fake-signature_d4dash';
const CLAIMS = {
  userId: '4242',
  organizationId: 'org_fake_d4',
  roleCode: 'EMPLOYEE',
  tokenId: '6a1f0c2e-4b7d-4e9a-8c3b-1d2e3f4a5b6c',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_900,
};
const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

const db: { role: string; statsError: unknown } = { role: 'EMPLOYEE', statsError: undefined };

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0d4d',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-dashboard-test',
    S3_BUCKET: 'fake-recordings-bucket',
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
  appModule = await import('../../src/app.js');
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  db.role = 'EMPLOYEE';
  db.statsError = undefined;
  mocks.prepareLoginService.mockResolvedValue(undefined);
  mocks.verifyTenantAccessToken.mockImplementation(async () => ({ ...CLAIMS, roleCode: db.role }));
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('AS user_status')) {
      return {
        rows: [{ user_status: 'active', role_code: db.role, organization_status: 'active', employment_status: db.role === 'COMPANY_ADMIN' ? null : 'active' }],
      };
    }
    if (db.statsError !== undefined) {
      throw db.statsError;
    }
    if (sql.includes('FILTER (WHERE r.upload_status')) return { rows: [{ recordings: '2', uploaded: '1', failed: '1', uploading: '0' }] };
    if (sql.includes('FROM public.employees x')) return { rows: [{ total: '6', active: '5' }] };
    if (sql.includes('GROUP BY e.employee_id')) return { rows: [{ employee_id: '00000000-0000-4000-8000-000000000055', employee_code: 'D3V-EMP-02', full_name: 'Fake Employee', recordings: '2' }] };
    if (sql.includes('GROUP BY c.category_id')) return { rows: [{ category_id: '1', category_name: 'Fake Category', recordings: '2' }] };
    if (sql.includes('GROUP BY r.recording_date')) return { rows: [] };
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

const get = (path: string) => request(appModule.app).get(path).set('Authorization', AUTH_HEADER);
const dashboardQueries = (): string[] =>
  mocks.query.mock.calls.map(([sql]) => String(sql)).filter((sql) => !sql.includes('AS user_status'));

describe('GET /api/dashboard/stats', () => {
  it('401 without a token, with no-store and no statistics query', async () => {
    const res = await request(appModule.app).get('/api/dashboard/stats');
    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(dashboardQueries()).toEqual([]);
  });

  it.each([
    ['EMPLOYEE', 'own', null],
    ['MANAGER', 'team', { total: 6, active: 5 }],
    ['COMPANY_ADMIN', 'organization', { total: 6, active: 5 }],
  ])('%s: 200 with the %s scope', async (role, scope, employees) => {
    db.role = role;

    const res = await get('/api/dashboard/stats');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.stats).toMatchObject({
      scope,
      totals: { recordings: 2, uploaded: 1, failed: 1, uploading: 0 },
      employees,
      analysis: { pending: 1, analysed: 0 },
      byEmployee: [{ employeeId: '00000000-0000-4000-8000-000000000055', recordings: 2 }],
      byCategory: [{ categoryId: '1', recordings: 2 }],
    });
    expect(res.body.stats.byDay).toHaveLength(30);
    expect(JSON.stringify(res.body)).not.toMatch(/storage|bucket|tenants\//i);
  });

  it('every statistics query uses the token\'s organization and user as bound parameters', async () => {
    db.role = 'MANAGER';
    await get('/api/dashboard/stats');
    const calls = mocks.query.mock.calls.filter(([sql]) => !String(sql).includes('AS user_status'));
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const [sql, params] of calls) {
      expect(String(sql)).toContain('$1');
      expect((params as unknown[]).slice(0, 2)).toEqual(['org_fake_d4', '4242']);
    }
  });

  it.each(['days=7', 'organizationId=other_org', 'page=1'])('400 for ?%s: the endpoint takes no parameters', async (queryString) => {
    const res = await get(`/api/dashboard/stats?${queryString}`);
    expect(res.status).toBe(400);
    expect(dashboardQueries()).toEqual([]);
  });

  it('503 with a generic message when the database fails', async () => {
    db.statsError = new Error('fake database down');
    const res = await get('/api/dashboard/stats');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('fake database down');
  });
});
