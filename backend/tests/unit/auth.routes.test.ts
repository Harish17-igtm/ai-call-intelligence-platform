/**
 * Endpoint tests for POST /api/auth/login (Y4 Stage 2).
 *
 * The real Express app, request logger, central error handler and rate limiter run. Only the
 * login service is replaced by a fake that keeps its real error classes. No database, network
 * or .env access: fabricated environment values are set with vi.stubEnv before any module is
 * loaded. All identities, codes, passwords and tokens are fabricated.
 */
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ login: vi.fn(), prepareLoginService: vi.fn() }));

vi.mock('../../src/modules/auth/login.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/login.service.js')>()),
  login: mocks.login,
  prepareLoginService: mocks.prepareLoginService,
}));

type AppModule = typeof import('../../src/app.js');
type LoginModule = typeof import('../../src/modules/auth/login.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');
type RoutesModule = typeof import('../../src/routes/auth.routes.js');
let appModule: AppModule;
let loginModule: LoginModule;
let loggerModule: LoggerModule;
let routes: RoutesModule;

// ---------------------------------------------------------------------------
// Fabricated values
// ---------------------------------------------------------------------------

const ORG_CODE = 'FAKEORG-ROUTE';
const IDENTIFIER = 'route.user@example.test';
const PASSWORD = 'FAKE-route-password-123!';
const TOKEN = 'fake.route.token-value';
const BODY = { organizationCode: ORG_CODE, loginIdentifier: IDENTIFIER, password: PASSWORD };
const SUCCESS = {
  accessToken: TOKEN,
  tokenType: 'Bearer',
  expiresAt: 1_900_000_000,
  user: { userId: '4242', organizationId: 'org_route_01', roleCode: 'EMPLOYEE' },
};
const LOGIN_PATH = '/api/auth/login';

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0002',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-route-test',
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
  loginModule = await import('../../src/modules/auth/login.service.js');
  routes = await import('../../src/routes/auth.routes.js');
  appModule = await import('../../src/app.js');
});

beforeEach(() => {
  mocks.login.mockReset();
  mocks.prepareLoginService.mockReset();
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

/** A fresh application, so every test starts with an empty rate-limit counter. */
const freshApp = () => appModule.createApp();

/** Everything written to the logger or the console during the test, as one string. */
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

function expectNothingSensitiveLogged(): void {
  const text = loggedText();
  for (const secret of [ORG_CODE, IDENTIFIER, PASSWORD, TOKEN]) {
    expect(text).not.toContain(secret);
  }
}

// ---------------------------------------------------------------------------
// Success and request handling
// ---------------------------------------------------------------------------

describe('POST /api/auth/login: success', () => {
  it('answers 200 with the login result and Cache-Control: no-store', async () => {
    mocks.login.mockResolvedValue(SUCCESS);
    const res = await request(freshApp()).post(LOGIN_PATH).send(BODY);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(SUCCESS);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(mocks.login).toHaveBeenCalledTimes(1);
    expect(mocks.login).toHaveBeenCalledWith(BODY);
    expectNothingSensitiveLogged();
  });

  it('passes the parsed JSON body unchanged, so the service can reject unexpected fields', async () => {
    mocks.login.mockResolvedValue(SUCCESS);
    const body = { ...BODY, organizationId: 'org_from_request' };
    await request(freshApp()).post(LOGIN_PATH).send(body);
    expect(mocks.login).toHaveBeenCalledWith(body);
  });

  it('passes no body for non-JSON content; the service then rejects the request', async () => {
    mocks.login.mockRejectedValue(new loginModule.LoginInputError('input'));
    const res = await request(freshApp()).post(LOGIN_PATH).set('Content-Type', 'text/plain').send('organizationCode=x');
    expect(mocks.login).toHaveBeenCalledWith(undefined);
    expect(res.status).toBe(400);
  });

  it('rejects malformed JSON with 400 before the service is called', async () => {
    const res = await request(freshApp())
      .post(LOGIN_PATH)
      .set('Content-Type', 'application/json')
      .send('{"organizationCode": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it('does not answer GET', async () => {
    const res = await request(freshApp()).get(LOGIN_PATH);
    expect(res.status).toBe(404);
    expect(mocks.login).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------

describe('POST /api/auth/login: errors', () => {
  it('answers 400 with a generic body that does not name the invalid field', async () => {
    mocks.login.mockRejectedValue(new loginModule.LoginInputError('organizationCode'));
    const res = await request(freshApp()).post(LOGIN_PATH).send(BODY);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'BAD_REQUEST', message: 'The login request is not valid.', requestId: res.headers['x-request-id'] },
    });
    expect(JSON.stringify(res.body)).not.toContain('organizationCode');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('answers 401 with one identical body for every credential failure and logs only the reason', async () => {
    const reasons = [
      'no_account',
      'ambiguous_account',
      'wrong_password',
      'invalid_stored_hash',
      'platform_account',
      'role_not_allowed',
      'user_not_active',
      'organization_not_active',
      'employee_not_active',
    ] as const;
    const bodies = new Set<string>();

    for (const reason of reasons) {
      mocks.login.mockRejectedValueOnce(new loginModule.InvalidCredentialsError(reason));
      const res = await request(freshApp()).post(LOGIN_PATH).send(BODY);

      expect(res.status).toBe(401);
      const { requestId, ...rest } = res.body.error as Record<string, unknown>;
      expect(requestId).toBe(res.headers['x-request-id']);
      expect(rest).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid organization code, login ID or password.' });
      expect(JSON.stringify(res.body)).not.toContain(reason);
      expect(loggerModule.logger.warn).toHaveBeenCalledWith({ requestId, reason }, 'Login rejected');
      bodies.add(JSON.stringify(rest));
    }

    expect(bodies.size).toBe(1);
    expectNothingSensitiveLogged();
  });

  it('answers 503 for an unavailable login and logs the error type only', async () => {
    mocks.login.mockRejectedValue(new loginModule.LoginUnavailableError());
    const res = await request(freshApp()).post(LOGIN_PATH).send(BODY);

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'The service is temporarily unavailable. Please try again later.',
    });
    expect(loggerModule.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ error: { type: 'ServiceUnavailableError' } }),
      'Service temporarily unavailable',
    );
    expectNothingSensitiveLogged();
  });

  it('answers 500 for an unexpected error without revealing its message', async () => {
    mocks.login.mockRejectedValue(new Error(`fabricated internal detail ${PASSWORD}`));
    const res = await request(freshApp()).post(LOGIN_PATH).send(BODY);

    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' });
    expect(JSON.stringify(res.body)).not.toContain('fabricated internal detail');
    expectNothingSensitiveLogged();
  });
});

// ---------------------------------------------------------------------------
// Rate limiting (owner-approved: 10 requests per IP per minute)
// ---------------------------------------------------------------------------

describe('POST /api/auth/login: rate limit', () => {
  it('uses the approved policy of 10 requests per 60 seconds', () => {
    expect(routes.LOGIN_RATE_LIMIT_MAX).toBe(10);
    expect(routes.LOGIN_RATE_LIMIT_WINDOW_MS).toBe(60_000);
  });

  it('allows 10 failed attempts and blocks the 11th with 429 without calling the service', async () => {
    const app = freshApp();
    mocks.login.mockRejectedValue(new loginModule.InvalidCredentialsError('wrong_password'));

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await request(app).post(LOGIN_PATH).send(BODY);
      expect(res.status).toBe(401);
    }
    const blocked = await request(app).post(LOGIN_PATH).send(BODY);

    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many login attempts. Please try again later.',
    });
    expect(blocked.headers['cache-control']).toBe('no-store');
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(mocks.login).toHaveBeenCalledTimes(10);
    expectNothingSensitiveLogged();
  });

  it('counts successful logins too', async () => {
    const app = freshApp();
    mocks.login.mockResolvedValue(SUCCESS);

    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect((await request(app).post(LOGIN_PATH).send(BODY)).status).toBe(200);
    }
    expect((await request(app).post(LOGIN_PATH).send(BODY)).status).toBe(429);
  });

  it('publishes the policy in the standard RateLimit-Policy header', async () => {
    mocks.login.mockResolvedValue(SUCCESS);
    const res = await request(freshApp()).post(LOGIN_PATH).send(BODY);
    const policy = String(res.headers['ratelimit-policy']);
    expect(policy).toContain('q=10');
    expect(policy).toContain('w=60');
  });

  it('gives every application instance its own counter', async () => {
    const first = freshApp();
    mocks.login.mockResolvedValue(SUCCESS);
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      await request(first).post(LOGIN_PATH).send(BODY);
    }
    expect((await request(first).post(LOGIN_PATH).send(BODY)).status).toBe(429);
    expect((await request(freshApp()).post(LOGIN_PATH).send(BODY)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Router setup
// ---------------------------------------------------------------------------

describe('createAuthRouter', () => {
  it('prepares the login service (dummy hash) when the router is created', () => {
    routes.createAuthRouter();
    expect(mocks.prepareLoginService).toHaveBeenCalledTimes(1);
  });

  it('does not fail when the preparation fails', async () => {
    mocks.prepareLoginService.mockRejectedValue(new Error('fabricated preparation failure'));
    expect(() => routes.createAuthRouter()).not.toThrow();
    // Give the rejected promise a chance to settle: an unhandled rejection would fail the run.
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
});
