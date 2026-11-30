/**
 * Authorization boundary between the Super Admin (platform) API and the tenant API, checked on EVERY route of both, not just a sample.
 * The real Express app runs with the real platform and tenant token verification and the real middleware; only the database module is a
 * fake that records what is asked. No database, network or .env access. All values are fabricated.
 */
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  withTenantTransaction: vi.fn(),
  withPlatformTransaction: vi.fn(),
  withPlatformActorTransaction: vi.fn(),
  query: vi.fn(),
  prepareLoginService: vi.fn(),
}));

vi.mock('../../src/database/connection.js', () => {
  class PlatformActorRejectedError extends Error {}
  class PlatformIdentityRejectedError extends Error {}
  class PlatformDatabaseNotConfiguredError extends Error {}
  class DatabaseConfigurationError extends Error {}
  return {
    withTenantTransaction: mocks.withTenantTransaction,
    withPlatformTransaction: mocks.withPlatformTransaction,
    withPlatformActorTransaction: mocks.withPlatformActorTransaction,
    platformActorFromVerifiedUserId: (id: string) => id,
    queryLoginAccountRows: vi.fn(),
    PlatformActorRejectedError, PlatformIdentityRejectedError, PlatformDatabaseNotConfiguredError, DatabaseConfigurationError,
  };
});
vi.mock('../../src/modules/auth/login.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/login.service.js')>()),
  prepareLoginService: mocks.prepareLoginService,
}));

const PLATFORM_SECRET = 'FAKE-platform-signing-secret-never-use-in-production-aaa1';
const TENANT_SECRET = 'FAKE-tenant-signing-secret-never-use-in-production-bbb2';
let app: import('express').Express;
let platformToken: string;
let tenantToken: string;

const superAdmin = { full_name: 'Fake Super Admin', status: 'active', role_code: 'SUPER_ADMIN', organization_id: null, email: 'fake.super@example.test' };
const state: { account: Record<string, unknown> | null } = { account: superAdmin };
const bearer = (t: string): string => `Bearer ${t}`;

type Method = 'get' | 'post' | 'put' | 'patch';
/** Every route of the platform API (platform.routes.ts and platform-auth.routes.ts), with a syntactically valid path. */
const PLATFORM_ROUTES: ReadonlyArray<readonly [Method, string]> = [
  ['get', '/api/platform/auth/me'],
  ['get', '/api/platform/overview'],
  ['get', '/api/platform/organizations'],
  ['post', '/api/platform/organizations'],
  ['get', '/api/platform/organizations/org_a'],
  ['patch', '/api/platform/organizations/org_a/status'],
  ['put', '/api/platform/organizations/org_a/subscription/limits'],
  ['post', '/api/platform/organizations/org_a/subscription'],
  ['patch', '/api/platform/organizations/org_a/subscription'],
  ['get', '/api/platform/company-admins'],
  ['patch', '/api/platform/company-admins/12/status'],
  ['get', '/api/platform/subscription-plans'],
  ['post', '/api/platform/subscription-plans'],
  ['patch', '/api/platform/subscription-plans/3'],
  ['get', '/api/platform/ai-limits'],
  ['get', '/api/platform/usage'],
  ['get', '/api/platform/audit-logs'],
  ['get', '/api/platform/settings'],
];
/** Every protected route of the tenant API (auth, departments, employees, recordings, dashboard, lookups). */
const TENANT_ROUTES: ReadonlyArray<readonly [Method, string]> = [
  ['get', '/api/auth/me'],
  ['post', '/api/auth/change-password'],
  ['get', '/api/dashboard/stats'],
  ['get', '/api/departments'],
  ['post', '/api/departments'],
  ['get', '/api/employees'],
  ['post', '/api/employees'],
  ['patch', '/api/employees/1'],
  ['patch', '/api/employees/1/deactivate'],
  ['get', '/api/recordings'],
  ['post', '/api/recordings'],
  ['get', '/api/recordings/mine'],
  ['get', '/api/recordings/employee-options'],
  ['get', '/api/recordings/rec_1'],
  ['get', '/api/recordings/rec_1/playback-url'],
  ['get', '/api/call-categories'],
  ['get', '/api/product-services'],
];

beforeAll(async () => {
  const env: Record<string, string> = {
    NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:3000', JWT_SECRET: TENANT_SECRET, PLATFORM_JWT_SECRET: PLATFORM_SECRET,
    PLATFORM_RATE_LIMIT_HMAC_SECRET: 'FAKE-rate-limit-hmac-secret-never-use-ccc3', JWT_ACCESS_EXPIRES_IN: '15m', JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db', DB_APP_USER: 'fake_app_user', DB_APP_PASSWORD: 'FAKE-app-password', DB_PLATFORM_USER: 'fake_platform_user',
    DB_PLATFORM_PASSWORD: 'FAKE-platform-password', S3_BUCKET: 'fake-bucket', S3_ENDPOINT: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '', REDIS_PASSWORD: '',
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  mocks.prepareLoginService.mockResolvedValue(undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const logger = await import('../../src/common/logger.js');
  for (const m of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) vi.spyOn(logger.logger, m).mockImplementation(() => undefined);
  app = (await import('../../src/app.js')).app;
  platformToken = (await (await import('../../src/modules/platform-auth/platform-token.service.js')).createPlatformAccessToken('4242')).token;
  tenantToken = (await (await import('../../src/modules/auth/token.service.js')).createTenantAccessToken({ userId: '4242', organizationId: 'org_fake_1', roleCode: 'COMPANY_ADMIN' })).token;
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  state.account = superAdmin;
  mocks.prepareLoginService.mockResolvedValue(undefined);
  mocks.withPlatformTransaction.mockImplementation(async (work: (c: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }));
  mocks.withPlatformActorTransaction.mockImplementation(async (_actor: unknown, work: (c: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }));
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE u.user_id = $1')) return { rows: state.account === null ? [] : [state.account] };
    return { rows: [] };
  });
});
afterEach(() => vi.clearAllMocks());

const send = (method: Method, path: string, token?: string) => {
  const call = request(app)[method](path);
  return (token === undefined ? call : call.set('Authorization', bearer(token))).send({});
};
const nothingTouchedTheDatabase = (): void => {
  expect(mocks.withPlatformActorTransaction).not.toHaveBeenCalled();
  expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
};

describe('the route lists are complete (so the checks below cover everything)', () => {
  it('names every platform route that platform.routes.ts and platform-auth.routes.ts register', async () => {
    const { readFileSync } = await import('node:fs');
    const source = ['platform.routes.ts', 'platform-auth.routes.ts']
      .map((file) => readFileSync(new URL(`../../src/routes/${file}`, import.meta.url), 'utf8')).join('\n');
    const registered = [...source.matchAll(/router\.(get|post|put|patch|delete)\('/g)].length;
    // POST /api/platform/auth/login is public by design (rate limited) and is therefore the one route that is not in PLATFORM_ROUTES.
    expect(source).toContain("router.post('/login'");
    expect(registered).toBe(PLATFORM_ROUTES.length + 1);
  });
});

describe('platform API: only an active SUPER_ADMIN with a platform token', () => {
  it.each(PLATFORM_ROUTES)('%s %s answers 401 without a token', async (method, path) => {
    const res = await send(method, path);
    expect(res.status).toBe(401);
    nothingTouchedTheDatabase();
  });

  it.each(PLATFORM_ROUTES)('%s %s answers 401 for a tenant (Company Admin) token', async (method, path) => {
    const res = await send(method, path, tenantToken);
    expect(res.status).toBe(401);
    nothingTouchedTheDatabase();
  });

  it.each(PLATFORM_ROUTES)('%s %s answers 401 for a malformed or invalid token', async (method, path) => {
    expect((await send(method, path, 'not.a.jwt')).status).toBe(401);
    expect((await send(method, path, `${platformToken}tampered`)).status).toBe(401);
    nothingTouchedTheDatabase();
  });

  const NOT_ALLOWED: ReadonlyArray<readonly [string, Record<string, unknown> | null]> = [
    ['an inactive Super Admin', { ...superAdmin, status: 'inactive' }],
    ['a suspended Super Admin', { ...superAdmin, status: 'suspended' }],
    ['an account that is not a Super Admin', { ...superAdmin, role_code: 'COMPANY_ADMIN', organization_id: 'org_a' }],
    ['a SUPER_ADMIN row that belongs to an organization', { ...superAdmin, organization_id: 'org_a' }],
    ['a deleted account', null],
  ];
  describe.each(NOT_ALLOWED)('with a valid platform token for %s', (_name, row) => {
    it.each(PLATFORM_ROUTES)('%s %s answers 401 and performs no platform work', async (method, path) => {
      state.account = row;
      const res = await send(method, path, platformToken);
      expect(res.status).toBe(401);
      expect(JSON.stringify(res.body)).not.toMatch(/inactive|suspended|role|organization/i);
      nothingTouchedTheDatabase();
    });
  });

  it('still allows an active Super Admin with a valid platform token (behaviour preserved)', async () => {
    const me = await send('get', '/api/platform/auth/me', platformToken);
    expect(me.status).toBe(200);
    const settings = await send('get', '/api/platform/settings', platformToken);
    expect(settings.status).toBe(200);
  });
});

describe('tenant API: a platform token is never accepted', () => {
  it.each(TENANT_ROUTES)('%s %s answers 401 for a platform (Super Admin) token', async (method, path) => {
    const res = await send(method, path, platformToken);
    expect(res.status).toBe(401);
    nothingTouchedTheDatabase();
  });

  it.each(TENANT_ROUTES)('%s %s answers 401 without a token (behaviour preserved)', async (method, path) => {
    const res = await send(method, path);
    expect(res.status).toBe(401);
    nothingTouchedTheDatabase();
  });
});
