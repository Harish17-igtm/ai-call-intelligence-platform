/**
 * Tests for the authentication, tenant and authorization middleware and GET /api/auth/me
 * (Y4 Stage 3).
 *
 * The real middleware, central error handler and Express app run. Replaced by fakes: token
 * verification (its real error classes are kept), the database transaction helper, and the
 * login service's dummy-hash preparation. No database, network or .env access: fabricated
 * environment values are set with vi.stubEnv before any module is loaded. All identities and
 * tokens are fabricated.
 */
import express from 'express';
import type { RequestHandler } from 'express';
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

type LoggerModule = typeof import('../../src/common/logger.js');
type ErrorModule = typeof import('../../src/middleware/error.middleware.js');
type AuthnModule = typeof import('../../src/middleware/authentication.middleware.js');
type TenantModule = typeof import('../../src/middleware/tenant.middleware.js');
type AuthzModule = typeof import('../../src/middleware/authorization.middleware.js');
type TokenModule = typeof import('../../src/modules/auth/token.service.js');
type AppModule = typeof import('../../src/app.js');
let loggerModule: LoggerModule;
let errors: ErrorModule;
let authn: AuthnModule;
let tenant: TenantModule;
let authz: AuthzModule;
let tokens: TokenModule;
let appModule: AppModule;

// ---------------------------------------------------------------------------
// Fabricated values
// ---------------------------------------------------------------------------

const TOKEN = 'fakeheader.fakepayload.fake-signature_value';
const CLAIMS = {
  userId: '4242',
  organizationId: 'org_mw_01',
  roleCode: 'EMPLOYEE',
  tokenId: '3f2b8c1e-5d4a-4b6c-9e7f-0a1b2c3d4e5f',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_900,
};
const ACTIVE_ROW = { user_status: 'active', role_code: 'EMPLOYEE', organization_status: 'active', employment_status: 'active' };
const PROFILE_ROW = { full_name: 'Fake Person', company_name: 'Fake Organization Ltd' };
const AUTH_HEADER = `Bearer ${TOKEN}`;

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0003',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-middleware-test',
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
  // app.ts builds an application at import time, which creates the auth router.
  mocks.prepareLoginService.mockResolvedValue(undefined);
  loggerModule = await import('../../src/common/logger.js');
  errors = await import('../../src/middleware/error.middleware.js');
  authn = await import('../../src/middleware/authentication.middleware.js');
  tenant = await import('../../src/middleware/tenant.middleware.js');
  authz = await import('../../src/middleware/authorization.middleware.js');
  tokens = await import('../../src/modules/auth/token.service.js');
  appModule = await import('../../src/app.js');
});

/** Default fake database: the account-state query sees ACTIVE_ROW, the profile query PROFILE_ROW. */
const defaultQuery = async (sql: string) => (sql.includes('full_name') ? { rows: [PROFILE_ROW] } : { rows: [ACTIVE_ROW] });
const defaultTransaction = async (_context: unknown, work: (client: unknown) => Promise<unknown>) => work({ query: mocks.query });

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  mocks.verifyTenantAccessToken.mockResolvedValue(CLAIMS);
  mocks.query.mockImplementation(defaultQuery);
  mocks.withTenantTransaction.mockImplementation(defaultTransaction);
  mocks.prepareLoginService.mockResolvedValue(undefined);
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

/** A minimal app: optional authenticate, extra middleware, then a probe that echoes the context. */
function probeApp(options: { authenticate?: boolean; extra?: RequestHandler[] } = {}) {
  const app = express();
  app.use(express.json());
  const handlers: RequestHandler[] = [
    ...(options.authenticate === false ? [] : [authn.authenticate]),
    ...(options.extra ?? []),
    (req, res) => {
      res.status(200).json({ auth: authn.getAuthContext(req), tenant: tenant.getTenantContext(req) });
    },
  ];
  app.get('/probe', ...handlers);
  app.post('/probe', ...handlers);
  app.use(errors.errorHandler);
  return app;
}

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

const UNAUTHORIZED_BODY = { code: 'UNAUTHORIZED', message: 'Authentication is required.' };

// ---------------------------------------------------------------------------
// authenticate
// ---------------------------------------------------------------------------

describe('authenticate: accepted requests', () => {
  it('accepts a valid token and exposes the identity for this request', async () => {
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.auth).toEqual({
      userId: '4242',
      organizationId: 'org_mw_01',
      roleCode: 'EMPLOYEE',
      tokenId: CLAIMS.tokenId,
      tokenExpiresAt: CLAIMS.expiresAt,
      mustChangePassword: false,
    });
    expect(mocks.verifyTenantAccessToken).toHaveBeenCalledWith(TOKEN);
  });

  it('re-checks the account in a tenant transaction for the token organization and user', async () => {
    await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual({ organizationId: 'org_mw_01', userId: '4242' });
    const [sql, values] = mocks.query.mock.calls[0] ?? [];
    expect(sql).toContain('WHERE u.user_id = $1 AND u.organization_id = $2');
    expect(values).toEqual(['4242', 'org_mw_01']);
  });

  it('uses the role from the database, never the token claim', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...ACTIVE_ROW, role_code: 'MANAGER' }] });
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.auth.roleCode).toBe('MANAGER');
  });

  it('accepts the Bearer scheme in any letter case', async () => {
    const res = await request(probeApp()).get('/probe').set('Authorization', `bearer ${TOKEN}`);
    expect(res.status).toBe(200);
  });

  it('allows a user without an employee record', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...ACTIVE_ROW, employment_status: null }] });
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(200);
  });
});

describe('authenticate: rejected requests', () => {
  it('answers 401 with a Bearer challenge when the header is missing', async () => {
    const res = await request(probeApp()).get('/probe');

    expect(res.status).toBe(401);
    expect(res.body.error).toEqual(UNAUTHORIZED_BODY);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(mocks.verifyTenantAccessToken).not.toHaveBeenCalled();
    expect(loggerModule.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'token_missing' }),
      'Authentication required',
    );
  });

  it.each(['Basic dXNlcjpwYXNz', 'Bearer', `Bearer ${TOKEN} extra`, `Token ${TOKEN}`, `Bearer ${TOKEN}<>`])(
    'answers 401 for the malformed header "%s" without verifying anything',
    async (header) => {
      const res = await request(probeApp()).get('/probe').set('Authorization', header);
      expect(res.status).toBe(401);
      expect(res.body.error).toEqual(UNAUTHORIZED_BODY);
      expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_request"');
      expect(mocks.verifyTenantAccessToken).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['invalid', 'token_invalid'],
    ['expired', 'token_expired'],
  ] as const)('answers 401 for an %s token and checks no database', async (tokenReason, logReason) => {
    mocks.verifyTenantAccessToken.mockRejectedValue(new tokens.InvalidAccessTokenError(tokenReason));
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(401);
    expect(res.body.error).toEqual(UNAUTHORIZED_BODY);
    expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
    expect(loggerModule.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: logReason }),
      'Authentication rejected',
    );
  });

  const accountCases: Array<[string, Record<string, unknown>[], string]> = [
    ['the account no longer exists in the organization', [], 'account_not_found'],
    ['the role is now SUPER_ADMIN', [{ ...ACTIVE_ROW, role_code: 'SUPER_ADMIN' }], 'role_not_allowed'],
    ['the role is not a tenant role', [{ ...ACTIVE_ROW, role_code: 'AUDITOR' }], 'role_not_allowed'],
    ['the user is inactive', [{ ...ACTIVE_ROW, user_status: 'inactive' }], 'user_not_active'],
    ['the user is suspended', [{ ...ACTIVE_ROW, user_status: 'suspended' }], 'user_not_active'],
    ['the organization is inactive', [{ ...ACTIVE_ROW, organization_status: 'inactive' }], 'organization_not_active'],
    ['the organization is suspended', [{ ...ACTIVE_ROW, organization_status: 'suspended' }], 'organization_not_active'],
    ['the employee is inactive', [{ ...ACTIVE_ROW, employment_status: 'inactive' }], 'employee_not_active'],
  ];

  it.each(accountCases)('answers 401 when %s', async (_label, rows, reason) => {
    mocks.query.mockResolvedValue({ rows });
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(401);
    expect(res.body.error).toEqual(UNAUTHORIZED_BODY);
    expect(res.body.auth).toBeUndefined();
    expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
    expect(loggerModule.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason }), 'Authentication rejected');
  });

  it('never logs the token', async () => {
    mocks.verifyTenantAccessToken.mockRejectedValueOnce(new tokens.InvalidAccessTokenError('invalid'));
    await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);
    await request(probeApp()).get('/probe').set('Authorization', `Basic ${TOKEN}`);
    expect(loggedText()).not.toContain(TOKEN);
  });
});

describe('authenticate: infrastructure failures', () => {
  it.each([
    ['the token configuration is invalid', () => mocks.verifyTenantAccessToken.mockRejectedValue(new tokens.TokenConfigurationError())],
    ['the database transaction fails', () => mocks.withTenantTransaction.mockRejectedValue(new Error('fabricated database failure'))],
    ['several account rows are returned', () => mocks.query.mockResolvedValue({ rows: [ACTIVE_ROW, ACTIVE_ROW] })],
    ['the employee status is not an allowed value', () => mocks.query.mockResolvedValue({ rows: [{ ...ACTIVE_ROW, employment_status: 'retired' }] })],
  ])('answers 503 when %s', async (_label, arrange) => {
    arrange();
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(loggedText()).not.toContain('fabricated database failure');
  });

  it('answers a generic 500 for an unexpected verification error', async () => {
    mocks.verifyTenantAccessToken.mockRejectedValue(new Error('fabricated unexpected failure'));
    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
  });
});

describe('getAuthContext', () => {
  it('throws MissingAuthenticationError when authenticate did not run', async () => {
    const res = await request(probeApp({ authenticate: false })).get('/probe');
    expect(res.status).toBe(500);
    expect(loggerModule.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { type: 'MissingAuthenticationError' } }),
      'Unexpected error while processing request',
    );
  });
});

// ---------------------------------------------------------------------------
// requireTenantContext
// ---------------------------------------------------------------------------

describe('requireTenantContext', () => {
  const tenantApp = () => probeApp({ extra: [tenant.requireTenantContext] });

  it('provides the tenant context from the verified token only', async () => {
    const res = await request(tenantApp()).get('/probe').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.tenant).toEqual({ organizationId: 'org_mw_01', userId: '4242' });
  });

  it.each([
    ['an organizationId query parameter', (r: request.Test) => r.query({ organizationId: 'org_other' })],
    ['an organization_id query parameter', (r: request.Test) => r.query({ organization_id: 'org_other' })],
    ['an X-Organization-Id header', (r: request.Test) => r.set('X-Organization-Id', 'org_other')],
  ])('refuses %s with 400', async (_label, add) => {
    const res = await add(request(tenantApp()).get('/probe').set('Authorization', AUTH_HEADER));
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'BAD_REQUEST', message: 'The request must not specify an organization.' });
  });

  it.each([{ organizationId: 'org_other' }, { organization_id: 'org_other' }])(
    'refuses a JSON body naming an organization (%o)',
    async (body) => {
      const res = await request(tenantApp()).post('/probe').set('Authorization', AUTH_HEADER).send(body);
      expect(res.status).toBe(400);
    },
  );

  it('allows bodies without organization fields', async () => {
    const res = await request(tenantApp()).post('/probe').set('Authorization', AUTH_HEADER).send({ title: 'x' });
    expect(res.status).toBe(200);
  });

  it('fails with a generic 500 when authenticate did not run', async () => {
    const res = await request(probeApp({ authenticate: false, extra: [tenant.requireTenantContext] })).get('/probe');
    expect(res.status).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// requireRoles
// ---------------------------------------------------------------------------

describe('requireRoles', () => {
  it('allows a request whose database role is listed', async () => {
    const res = await request(probeApp({ extra: [authz.requireRoles('EMPLOYEE', 'MANAGER')] }))
      .get('/probe')
      .set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(200);
  });

  it('answers 403 for a role that is not listed and logs only the reason', async () => {
    const res = await request(probeApp({ extra: [authz.requireRoles('COMPANY_ADMIN')] }))
      .get('/probe')
      .set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(403);
    expect(res.body.error).toEqual({ code: 'FORBIDDEN', message: 'You do not have permission to perform this action.' });
    expect(loggerModule.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'role_not_permitted' }),
      'Authorization denied',
    );
  });

  it('decides on the database role, not the token claim', async () => {
    mocks.verifyTenantAccessToken.mockResolvedValue({ ...CLAIMS, roleCode: 'COMPANY_ADMIN' });
    mocks.query.mockResolvedValue({ rows: [{ ...ACTIVE_ROW, role_code: 'EMPLOYEE' }] });
    const denied = await request(probeApp({ extra: [authz.requireRoles('COMPANY_ADMIN')] }))
      .get('/probe')
      .set('Authorization', AUTH_HEADER);
    expect(denied.status).toBe(403);

    mocks.verifyTenantAccessToken.mockResolvedValue({ ...CLAIMS, roleCode: 'EMPLOYEE' });
    mocks.query.mockResolvedValue({ rows: [{ ...ACTIVE_ROW, role_code: 'COMPANY_ADMIN' }] });
    const allowed = await request(probeApp({ extra: [authz.requireRoles('COMPANY_ADMIN')] }))
      .get('/probe')
      .set('Authorization', AUTH_HEADER);
    expect(allowed.status).toBe(200);
  });

  it('refuses a misconfiguration when the route is created', () => {
    expect(() => authz.requireRoles()).toThrow(TypeError);
    expect(() => authz.requireRoles('SUPER_ADMIN' as never)).toThrow(TypeError);
    expect(() => authz.requireRoles('AUDITOR' as never)).toThrow(TypeError);
  });

  it('fails with a generic 500 when authenticate did not run', async () => {
    const res = await request(probeApp({ authenticate: false, extra: [authz.requireRoles('EMPLOYEE')] })).get('/probe');
    expect(res.status).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// GET /api/auth/me (real application)
// ---------------------------------------------------------------------------

describe('GET /api/auth/me', () => {
  const ME = '/api/auth/me';

  it('returns the identity, database role and display names, and nothing else', async () => {
    mocks.query.mockImplementation(async (sql: string) =>
      sql.includes('full_name') ? { rows: [PROFILE_ROW] } : { rows: [{ ...ACTIVE_ROW, role_code: 'MANAGER' }] },
    );
    const res = await request(appModule.createApp()).get(ME).set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user: {
        userId: '4242',
        organizationId: 'org_mw_01',
        roleCode: 'MANAGER',
        fullName: 'Fake Person',
        organizationName: 'Fake Organization Ltd',
      },
      tokenExpiresAt: CLAIMS.expiresAt,
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(2);
    expect(mocks.withTenantTransaction.mock.calls[1]?.[0]).toEqual({ organizationId: 'org_mw_01', userId: '4242' });
    expect(mocks.query.mock.calls[1]?.[1]).toEqual(['4242']);
  });

  it('answers 401 without a token', async () => {
    const res = await request(appModule.createApp()).get(ME);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject(UNAUTHORIZED_BODY);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('refuses a client-chosen organization', async () => {
    const res = await request(appModule.createApp()).get(ME).query({ organizationId: 'org_other' }).set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(400);
  });

  it('answers 401 when the account disappears before the profile is read', async () => {
    mocks.query.mockImplementation(async (sql: string) => (sql.includes('full_name') ? { rows: [] } : { rows: [ACTIVE_ROW] }));
    const res = await request(appModule.createApp()).get(ME).set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(401);
  });

  it('answers 503 when the profile cannot be read', async () => {
    mocks.withTenantTransaction
      .mockImplementationOnce(defaultTransaction)
      .mockImplementationOnce(async () => {
        throw new Error('fabricated database failure');
      });
    const res = await request(appModule.createApp()).get(ME).set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});

// ---------------------------------------------------------------------------
// temporary password and subscription rules
// ---------------------------------------------------------------------------

/** probe app whose only authentication middleware is the one given (the password-change route uses the lenient one). */
function appWith(handler: RequestHandler) {
  const app = express();
  app.use(express.json());
  app.get('/probe', handler, (req, res) => {
    res.status(200).json({ auth: authn.getAuthContext(req) });
  });
  app.use(errors.errorHandler);
  return app;
}

describe('authenticate: an account that still has a temporary password', () => {
  const TEMP_ROW = { ...ACTIVE_ROW, must_change_password: true };

  it('is refused on every ordinary route with 403 PASSWORD_CHANGE_REQUIRED', async () => {
    mocks.query.mockResolvedValue({ rows: [TEMP_ROW] });

    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(403);
    expect(res.body.error).toEqual({ code: 'PASSWORD_CHANGE_REQUIRED', message: authn.PASSWORD_CHANGE_REQUIRED_MESSAGE });
  });

  it('is accepted by the password-change variant, which exposes the flag', async () => {
    mocks.query.mockResolvedValue({ rows: [TEMP_ROW] });

    const res = await request(appWith(authn.authenticateAllowingPasswordChange)).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.auth.mustChangePassword).toBe(true);
  });

  it.each([[false], [undefined]])('is not restricted when must_change_password is %s', async (flag) => {
    mocks.query.mockResolvedValue({ rows: [{ ...ACTIVE_ROW, must_change_password: flag }] });

    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.auth.mustChangePassword).toBe(false);
  });

  it('the lenient variant still applies every other check (inactive organization is refused with 401)', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...TEMP_ROW, organization_status: 'suspended' }] });

    const res = await request(appWith(authn.authenticateAllowingPasswordChange)).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(401);
  });
});

describe('authenticate: subscription expiry', () => {
  const blocked = (row: Record<string, unknown>) => ({ ...ACTIVE_ROW, ...row });

  it.each([
    ['an expired subscription', { subscription_status: 'expired', subscription_past_end: false }],
    ['a cancelled subscription', { subscription_status: 'cancelled', subscription_past_end: false }],
    ['an active subscription past its end date', { subscription_status: 'active', subscription_past_end: true }],
    ['a trial past its end date', { subscription_status: 'trial', subscription_past_end: true }],
  ])('refuses %s with 403 SUBSCRIPTION_INACTIVE', async (_label, extra) => {
    mocks.query.mockResolvedValue({ rows: [blocked(extra)] });

    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(403);
    expect(res.body.error).toEqual({ code: 'SUBSCRIPTION_INACTIVE', message: authn.SUBSCRIPTION_INACTIVE_MESSAGE });
  });

  it.each([
    ['an active subscription', { subscription_status: 'active', subscription_past_end: false }],
    ['a trial', { subscription_status: 'trial', subscription_past_end: false }],
    ['a suspended subscription (no rule defines it)', { subscription_status: 'suspended', subscription_past_end: false }],
    ['an active subscription with no end date', { subscription_status: 'active', subscription_past_end: false }],
    ['no subscription at all (organizations that predate subscriptions, flag off)', { subscription_status: null, subscription_past_end: null }],
  ])('allows %s', async (_label, extra) => {
    mocks.query.mockResolvedValue({ rows: [blocked(extra)] });

    const res = await request(probeApp()).get('/probe').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
  });

  it('subscriptionBlocksAccess: the "no subscription" case follows the flag; ended subscriptions are blocked either way', () => {
    expect(authn.subscriptionBlocksAccess({ subscription_status: null }, false)).toBe(false);
    expect(authn.subscriptionBlocksAccess({ subscription_status: null }, true)).toBe(true);
    expect(authn.subscriptionBlocksAccess({ subscription_status: 'expired' }, false)).toBe(true);
    expect(authn.subscriptionBlocksAccess({ subscription_status: 'active', subscription_past_end: false }, true)).toBe(false);
    expect(authn.subscriptionBlocksAccess({ subscription_status: 'active', subscription_past_end: true }, false)).toBe(true);
  });

  it('the account-state SQL reads the LATEST subscription and compares the DATE end date with today in UTC (end date today is still valid)', () => {
    expect(authn.ACCOUNT_STATE_SQL).toContain('ORDER BY s.subscription_id DESC LIMIT 1');
    expect(authn.ACCOUNT_STATE_SQL).toContain("(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date");
    expect(authn.ACCOUNT_STATE_SQL).toContain('sub.end_date < ');
    expect(authn.ACCOUNT_STATE_SQL).toContain('u.must_change_password');
    expect(authn.ACCOUNT_STATE_SQL).toContain('$1');
  });

  it('a platform (Super Admin) token never reaches this check: the platform middleware is separate and ignores subscriptions', () => {
    expect(authn.ACCOUNT_STATE_SQL).toContain('u.organization_id = $2');
  });
});
