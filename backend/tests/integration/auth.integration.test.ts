/**
 * Y4 Stage 5: login integration test against the SCRATCH database (ai_call_m1_scratch).
 *
 * Safety:
 * - Runs ONLY when explicitly switched on with AICIP_DB_INTEGRATION_TESTS=1. A normal
 *   `npm test` skips this whole file and opens no connection.
 * - Refuses to run (before any connection) unless the configuration targets exactly the scratch
 *   setup: DB_NAME ai_call_m1_scratch, a local DB_HOST, DB_PORT 5432 and DB_APP_USER m1s_app.
 *   Any other database, including the production database ai_call_intelligence, fails the run.
 * - Read-only: it only signs in (POST /api/auth/login) and calls GET /api/auth/me, plus one
 *   SELECT of current_database() and session_user. It never inserts, updates or deletes.
 * - The configuration comes from backend/.env, loaded by `node --env-file=.env`; nothing from
 *   it is printed. The pool is limited to 1 connection (the scratch app login allows 2).
 *
 * Needs the fixtures from tests/integration/fixtures/y4-auth-fixtures.sql (run once by the
 * owner as m1s_migrator). TEST_PASSWORD below is FABRICATED and valid only for those fixtures.
 * Not tested here: SUPER_ADMIN accounts (a non-superuser cannot create one; covered by the
 * unit tests) and timing behaviour.
 */
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ENABLED = process.env.AICIP_DB_INTEGRATION_TESTS === '1';

// ---------------------------------------------------------------------------
// Fixture values (see fixtures/y4-auth-fixtures.sql)
// ---------------------------------------------------------------------------

const TEST_PASSWORD = 'Y4-Scratch-Test-Only-2026!';
const CODE_A = 'Y4-TEST-A';
const CODE_B = 'Y4-TEST-B';
const CODE_S = 'Y4-TEST-S';
const CODE_I = 'Y4-TEST-I';
const ORG_A = 'y4_test_org_a';
const ORG_B = 'y4_test_org_b';
const ORG_S = 'y4_test_org_s';
const ORG_I = 'y4_test_org_i';
const EMPLOYEE_EMAIL = 'y4.employee@example.test';

const LOGIN = '/api/auth/login';
const ME = '/api/auth/me';
const INVALID_CREDENTIALS = { code: 'INVALID_CREDENTIALS', message: 'Invalid organization code, login ID or password.' };
const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

type AppModule = typeof import('../../src/app.js');
type ConnectionModule = typeof import('../../src/database/connection.js');
type TokenModule = typeof import('../../src/modules/auth/token.service.js');
type LookupModule = typeof import('../../src/modules/auth/account-lookup.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');

let appModule: AppModule;
let connection: ConnectionModule | undefined;
let tokens: TokenModule;
let lookup: LookupModule;
let loggerModule: LoggerModule;

/** Every token seen during the run; none may ever appear in a log entry. */
const seenTokens: string[] = [];
let employeeA: { userId: string; token: string } | undefined;

/** Throws (before any connection) unless the configuration targets the scratch setup. */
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
  if (problems.length > 0) {
    throw new Error(`Refusing to run the database integration test: ${problems.join('; ')}.`);
  }
}

const freshApp = () => appModule.createApp();

const signIn = (organizationCode: string, loginIdentifier: string, password = TEST_PASSWORD) =>
  request(freshApp()).post(LOGIN).send({ organizationCode, loginIdentifier, password });

function remember(token: unknown): string {
  expect(typeof token).toBe('string');
  seenTokens.push(token as string);
  return token as string;
}

/** The user id of a fixture account, read through the real login lookup (no table access). */
async function userIdOf(organizationCode: string, loginIdentifier: string): Promise<string> {
  const result = await lookup.findLoginAccounts({ loginIdentifier, organizationCode });
  if (result.kind !== 'single') {
    throw new Error('Fixture account not found: run tests/integration/fixtures/y4-auth-fixtures.sql first.');
  }
  return result.account.userId;
}

/** A token signed with the configured secret, as if issued at login (used for re-check tests). */
async function tokenFor(userId: string, organizationId: string, roleCode = 'EMPLOYEE'): Promise<string> {
  const issued = await tokens.createTenantAccessToken({ userId, organizationId, roleCode });
  return remember(issued.token);
}

describe.skipIf(!ENABLED)('Y4 login integration on the scratch database', () => {
  beforeAll(async () => {
    assertScratchTarget();
    vi.stubEnv('DB_POOL_MAX', '1');
    loggerModule = await import('../../src/common/logger.js');
    connection = await import('../../src/database/connection.js');
    tokens = await import('../../src/modules/auth/token.service.js');
    lookup = await import('../../src/modules/auth/account-lookup.service.js');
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
    expect(logged).not.toContain(TEST_PASSWORD);
    for (const token of seenTokens) {
      expect(logged).not.toContain(token);
    }
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Successful sign-in
  // -------------------------------------------------------------------------

  it('signs in an active employee by e-mail and returns only the documented fields', async () => {
    const res = await signIn(CODE_A, EMPLOYEE_EMAIL);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['accessToken', 'expiresAt', 'tokenType', 'user']);
    expect(res.body.tokenType).toBe('Bearer');
    expect(res.body.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(res.body.user).toMatchObject({ organizationId: ORG_A, roleCode: 'EMPLOYEE' });
    expect(res.body.user.userId).toMatch(/^[1-9][0-9]*$/);
    expect(JSON.stringify(res.body)).not.toContain('$argon2');
    expect(res.headers['cache-control']).toBe('no-store');
    employeeA = { userId: res.body.user.userId, token: remember(res.body.accessToken) };
  });

  it('works against the scratch database as m1s_app', async () => {
    expect(employeeA).toBeDefined();
    const target = await connection!.withTenantTransaction(
      { organizationId: ORG_A, userId: employeeA!.userId },
      async (client) => {
        const result = await client.query('SELECT pg_catalog.current_database() AS db, session_user AS login');
        return result.rows[0];
      },
    );
    expect(target).toEqual({ db: 'ai_call_m1_scratch', login: 'm1s_app' });
  });

  it('GET /api/auth/me returns the profile from the database', async () => {
    const res = await request(freshApp()).get(ME).set('Authorization', `Bearer ${employeeA!.token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user: {
        userId: employeeA!.userId,
        organizationId: ORG_A,
        roleCode: 'EMPLOYEE',
        fullName: 'Y4 Test Employee A',
        organizationName: 'Y4 Test Org A',
      },
      tokenExpiresAt: expect.any(Number),
    });
  });

  it('signs in with the employee code, ignoring letter case', async () => {
    const res = await signIn(CODE_A, 'y4-emp-a-001');
    expect(res.status).toBe(200);
    expect(res.body.user.userId).toBe(employeeA!.userId);
    remember(res.body.accessToken);
  });

  it('keeps tenants apart: the same e-mail in organization B is a different account', async () => {
    const res = await signIn(CODE_B, EMPLOYEE_EMAIL);
    expect(res.status).toBe(200);
    expect(res.body.user.organizationId).toBe(ORG_B);
    expect(res.body.user.userId).not.toBe(employeeA!.userId);

    const me = await request(freshApp()).get(ME).set('Authorization', `Bearer ${remember(res.body.accessToken)}`);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ organizationId: ORG_B, organizationName: 'Y4 Test Org B' });
  });

  it.each([
    ['a company admin without an employee record', 'y4.admin@example.test', 'COMPANY_ADMIN'],
    ['a manager', 'y4.manager@example.test', 'MANAGER'],
  ])('signs in %s', async (_label, email, roleCode) => {
    const res = await signIn(CODE_A, email);
    expect(res.status).toBe(200);
    expect(res.body.user.roleCode).toBe(roleCode);
    remember(res.body.accessToken);
  });

  // -------------------------------------------------------------------------
  // Rejected sign-in: one identical 401 for every reason
  // -------------------------------------------------------------------------

  it.each([
    ['a wrong password', CODE_A, EMPLOYEE_EMAIL, 'Wrong-Password-For-Test-1'],
    ['an unknown login ID', CODE_A, 'y4.nobody@example.test', TEST_PASSWORD],
    ['an unknown organization code', 'Y4-TEST-NONE', EMPLOYEE_EMAIL, TEST_PASSWORD],
    ['the organization code in other letter case (codes are case-sensitive)', 'y4-test-a', EMPLOYEE_EMAIL, TEST_PASSWORD],
    ['an inactive user', CODE_A, 'y4.inactive.user@example.test', TEST_PASSWORD],
    ['a suspended user', CODE_A, 'y4.suspended.user@example.test', TEST_PASSWORD],
    ['an inactive employee (DD-03)', CODE_A, 'y4.inactive.employee@example.test', TEST_PASSWORD],
    ['a suspended organization', CODE_S, 'y4.suspended.org.user@example.test', TEST_PASSWORD],
    ['an inactive organization', CODE_I, 'y4.inactive.org.user@example.test', TEST_PASSWORD],
    ['an identifier matching two accounts in one organization', CODE_A, 'y4.collision@example.test', TEST_PASSWORD],
  ])('rejects %s with the generic 401', async (_label, organizationCode, loginIdentifier, password) => {
    const res = await signIn(organizationCode, loginIdentifier, password);
    expect(res.status).toBe(401);
    const { requestId, ...error } = res.body.error as Record<string, unknown>;
    expect(typeof requestId).toBe('string');
    expect(error).toEqual(INVALID_CREDENTIALS);
    expect(res.body.accessToken).toBeUndefined();
  });

  it('answers 400 when the organization code is missing', async () => {
    const res = await request(freshApp()).post(LOGIN).send({ loginIdentifier: EMPLOYEE_EMAIL, password: TEST_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('blocks the 11th sign-in attempt within a minute', { timeout: 60_000 }, async () => {
    const app = freshApp();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const res = await request(app)
        .post(LOGIN)
        .send({ organizationCode: CODE_A, loginIdentifier: EMPLOYEE_EMAIL, password: 'Wrong-Password-For-Test-2' });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app)
      .post(LOGIN)
      .send({ organizationCode: CODE_A, loginIdentifier: EMPLOYEE_EMAIL, password: TEST_PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
  });

  // -------------------------------------------------------------------------
  // Every request is re-checked against the database (J-4)
  // -------------------------------------------------------------------------

  it.each([
    ['an inactive user', CODE_A, ORG_A, 'y4.inactive.user@example.test'],
    ['a suspended user', CODE_A, ORG_A, 'y4.suspended.user@example.test'],
    ['an inactive employee', CODE_A, ORG_A, 'y4.inactive.employee@example.test'],
    ['a user of a suspended organization', CODE_S, ORG_S, 'y4.suspended.org.user@example.test'],
    ['a user of an inactive organization', CODE_I, ORG_I, 'y4.inactive.org.user@example.test'],
  ])('refuses a valid token of %s on the next request', async (_label, organizationCode, organizationId, email) => {
    const token = await tokenFor(await userIdOf(organizationCode, email), organizationId);
    const res = await request(freshApp()).get(ME).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('refuses a token that names another organization than the user belongs to', async () => {
    const token = await tokenFor(employeeA!.userId, ORG_B);
    const res = await request(freshApp()).get(ME).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('uses the role from the database, not the role written in the token', async () => {
    const token = await tokenFor(employeeA!.userId, ORG_A, 'COMPANY_ADMIN');
    const res = await request(freshApp()).get(ME).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.roleCode).toBe('EMPLOYEE');
  });

  it('refuses a client-chosen organization and a missing token', async () => {
    const chosen = await request(freshApp())
      .get(ME)
      .query({ organizationId: ORG_B })
      .set('Authorization', `Bearer ${employeeA!.token}`);
    expect(chosen.status).toBe(400);

    const anonymous = await request(freshApp()).get(ME);
    expect(anonymous.status).toBe(401);
  });
});
