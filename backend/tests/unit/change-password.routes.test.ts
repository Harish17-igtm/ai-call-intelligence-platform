/**
 * Endpoint tests for POST /api/auth/change-password (first sign-in with a temporary password). The REAL authenticate middleware (lenient variant),
 * tenant middleware, controller and error handler run; the database module, the token verification and the password-change service are fakes.
 * No database, network or .env access. All values are fabricated.
 */
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ withTenantTransaction: vi.fn(), query: vi.fn(), verifyTenantAccessToken: vi.fn(), changeOwnPassword: vi.fn(), prepareLoginService: vi.fn() }));
vi.mock('../../src/database/connection.js', () => ({
  withTenantTransaction: mocks.withTenantTransaction, queryLoginAccountRows: vi.fn(), DatabaseConfigurationError: class DatabaseConfigurationError extends Error {},
}));
vi.mock('../../src/modules/auth/token.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/token.service.js')>()), verifyTenantAccessToken: mocks.verifyTenantAccessToken,
}));
vi.mock('../../src/modules/auth/password-change.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/password-change.service.js')>()), changeOwnPassword: mocks.changeOwnPassword,
}));
vi.mock('../../src/modules/auth/login.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/login.service.js')>()), prepareLoginService: mocks.prepareLoginService,
}));

const CLAIMS = { userId: '4242', organizationId: 'org_cp_01', roleCode: 'COMPANY_ADMIN', tokenId: '3f2b8c1e-5d4a-4b6c-9e7f-0a1b2c3d4e5f', issuedAt: 1_800_000_000, expiresAt: 1_800_000_900 };
const TEMP_ROW = { user_status: 'active', must_change_password: true, role_code: 'COMPANY_ADMIN', organization_status: 'active', employment_status: null };
const AUTH = 'Bearer fakeheader.fakepayload.fake-signature_value';
const CURRENT = 'Fake-Temporary-Pass-1!x';
const NEW = 'Brand-New-Passw0rd-Chosen';
let app: express.Express;
let PasswordChangeError: typeof import('../../src/modules/auth/password-change.service.js').PasswordChangeError;
let loggerModule: typeof import('../../src/common/logger.js');
const logged: string[] = [];

beforeAll(async () => {
  for (const [k, v] of Object.entries({
    NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:3000', JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0004', JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d', DB_NAME: 'fake_db', DB_APP_USER: 'fake_app', DB_APP_PASSWORD: 'FAKE-db-password', S3_BUCKET: 'fake-bucket', S3_ENDPOINT: '', S3_ACCESS_KEY: '',
    S3_SECRET_KEY: '', DB_PLATFORM_USER: 'fake_platform', DB_PLATFORM_PASSWORD: 'FAKE-platform-password', REDIS_PASSWORD: '',
  })) vi.stubEnv(k, v);
  mocks.prepareLoginService.mockResolvedValue(undefined);
  loggerModule = await import('../../src/common/logger.js');
  const authn = await import('../../src/middleware/authentication.middleware.js');
  const tenant = await import('../../src/middleware/tenant.middleware.js');
  const errors = await import('../../src/middleware/error.middleware.js');
  const controller = await import('../../src/modules/auth/auth.controller.js');
  ({ PasswordChangeError } = await import('../../src/modules/auth/password-change.service.js'));
  app = express();
  app.use(express.json());
  const route: RequestHandler[] = [authn.authenticateAllowingPasswordChange, tenant.requireTenantContext, controller.changePasswordHandler];
  app.post('/api/auth/change-password', ...route);
  app.get('/api/auth/ordinary', authn.authenticate, (_req, res) => { res.status(200).json({ ok: true }); });
  app.use(errors.errorHandler);
});

beforeEach(() => {
  logged.length = 0;
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.prepareLoginService.mockResolvedValue(undefined);
  mocks.verifyTenantAccessToken.mockResolvedValue(CLAIMS);
  mocks.query.mockResolvedValue({ rows: [TEMP_ROW] });
  mocks.withTenantTransaction.mockImplementation(async (_c: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }));
  mocks.changeOwnPassword.mockResolvedValue(undefined);
  for (const m of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
    vi.spyOn(loggerModule.logger, m).mockImplementation(((...args: unknown[]) => { logged.push(JSON.stringify(args)); }) as never);
  }
});
afterEach(() => { vi.restoreAllMocks(); });

const post = (body: unknown) => request(app).post('/api/auth/change-password').set('Authorization', AUTH).send(body as object);

describe('POST /api/auth/change-password', () => {
  it('accepts an account that still has a temporary password, changes the password and issues a FRESH tenant token (login-shaped answer)', async () => {
    const res = await post({ currentPassword: CURRENT, newPassword: NEW });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tokenType: 'Bearer', user: { userId: '4242', organizationId: 'org_cp_01', roleCode: 'COMPANY_ADMIN' } });
    expect(typeof res.body.accessToken).toBe('string');
    expect(res.body.accessToken.split('.')).toHaveLength(3);
    expect(typeof res.body.expiresAt).toBe('number');
    expect(mocks.changeOwnPassword).toHaveBeenCalledWith({ organizationId: 'org_cp_01', userId: '4242' }, CURRENT, NEW);
    expect(res.headers['cache-control']).toBeUndefined();
  });

  it('the same account is refused (403 PASSWORD_CHANGE_REQUIRED) by every ordinary tenant route', async () => {
    const res = await request(app).get('/api/auth/ordinary').set('Authorization', AUTH);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it.each([
    ['wrong_current_password', 403, 'INVALID_CURRENT_PASSWORD', 'The current password is not correct.'],
    ['same_password', 422, 'UNPROCESSABLE_ENTITY', 'The new password must be different from your current password.'],
    ['weak_password', 422, 'UNPROCESSABLE_ENTITY', 'The new password must have at least 12 characters.'],
  ] as const)('maps the refusal %s to %i without ending the session', async (reason, status, code, message) => {
    mocks.changeOwnPassword.mockRejectedValue(new PasswordChangeError(reason));

    const res = await post({ currentPassword: CURRENT, newPassword: NEW });

    expect(res.status).toBe(status);
    expect(res.body.error).toEqual({ code, message });
    expect(res.status).not.toBe(401);
  });

  it.each([
    ['no body', undefined],
    ['a missing new password', { currentPassword: CURRENT }],
    ['an empty current password', { currentPassword: '', newPassword: NEW }],
    ['an extra field (e.g. a chosen organization or role)', { currentPassword: CURRENT, newPassword: NEW, roleCode: 'SUPER_ADMIN' }],
    ['passwords that are not text', { currentPassword: 1, newPassword: 2 }],
    ['an array', [CURRENT, NEW]],
  ])('answers 400 for %s and changes nothing', async (_label, body) => {
    const res = await post(body);

    expect(res.status).toBe(400);
    expect(mocks.changeOwnPassword).not.toHaveBeenCalled();
  });

  it('answers 503 (and logs only an error type) when the change fails unexpectedly, and never echoes or logs a password', async () => {
    mocks.changeOwnPassword.mockRejectedValue(new Error(`fabricated failure mentioning ${NEW}`));

    const res = await post({ currentPassword: CURRENT, newPassword: NEW });

    expect(res.status).toBe(503);
    const output = JSON.stringify(res.body) + logged.join('\n');
    expect(output).not.toContain(NEW);
    expect(output).not.toContain(CURRENT);
  });

  it('requires a token (401) and still applies the other account checks (suspended organization: 401)', async () => {
    const none = await request(app).post('/api/auth/change-password').send({ currentPassword: CURRENT, newPassword: NEW });
    mocks.query.mockResolvedValue({ rows: [{ ...TEMP_ROW, organization_status: 'suspended' }] });
    const suspended = await post({ currentPassword: CURRENT, newPassword: NEW });

    expect([none.status, suspended.status]).toEqual([401, 401]);
    expect(mocks.changeOwnPassword).not.toHaveBeenCalled();
  });

  it('is still blocked when the subscription has expired (403 SUBSCRIPTION_INACTIVE)', async () => {
    mocks.query.mockResolvedValue({ rows: [{ ...TEMP_ROW, subscription_status: 'expired', subscription_past_end: true }] });

    const res = await post({ currentPassword: CURRENT, newPassword: NEW });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SUBSCRIPTION_INACTIVE');
  });
});
