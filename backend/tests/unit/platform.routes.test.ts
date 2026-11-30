/**
 * Endpoint tests for the Super Admin API (/api/platform/*). The real Express app runs with the REAL platform and tenant token
 * verification, the real platform authentication middleware, the real controllers, repository and error handler; only the database
 * module is a fake that records every SQL statement. No database, network or .env access. All values are fabricated.
 */
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyPassword } from '../../src/modules/auth/password.service.js';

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
let connection: typeof import('../../src/database/connection.js');

/** What the (faked) users/roles lookup of the platform middleware returns. */
const account = { full_name: 'Fake Super Admin', status: 'active', role_code: 'SUPER_ADMIN', organization_id: null, email: 'fake.super@example.test' };
const state: { account: Record<string, unknown> | null; failAudit: boolean; planDuplicate: boolean; orgDuplicate: boolean; pgError: string | null } = { account, failAudit: false, planDuplicate: false, orgDuplicate: false, pgError: null };
const bearer = (t: string): string => `Bearer ${t}`;
const sqlOf = (): string[] => mocks.query.mock.calls.map((c) => String(c[0]));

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
  connection = await import('../../src/database/connection.js');
  app = (await import('../../src/app.js')).app;
  platformToken = (await (await import('../../src/modules/platform-auth/platform-token.service.js')).createPlatformAccessToken('4242')).token;
  tenantToken = (await (await import('../../src/modules/auth/token.service.js')).createTenantAccessToken({ userId: '4242', organizationId: 'org_fake_1', roleCode: 'COMPANY_ADMIN' })).token;
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  state.account = account; state.failAudit = false; state.planDuplicate = false; state.orgDuplicate = false; state.pgError = null;
  mocks.prepareLoginService.mockResolvedValue(undefined);
  // the middleware's own account re-check (no actor)
  mocks.withPlatformTransaction.mockImplementation(async (work: (c: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }));
  mocks.withPlatformActorTransaction.mockImplementation(async (_actor: unknown, work: (c: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }));
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE u.user_id = $1')) return { rows: state.account === null ? [] : [state.account] };
    if (sql.startsWith('INSERT INTO public.audit_logs')) { if (state.failAudit) throw new Error('fabricated audit failure'); return { rows: [] }; }
    if (sql.includes('FROM public.organizations o ') && sql.startsWith('SELECT count(*)')) return { rows: [{ n: '1' }] };
    if (sql.includes('LIMIT $3 OFFSET $4') && sql.includes('FROM public.organizations o')) return { rows: [{ organization_id: 'org_a', company_name: 'Fake Co', organization_code: 'FAKE', status: 'active', created_at: new Date('2026-01-01T00:00:00Z'), updated_at: new Date('2026-01-02T00:00:00Z'), employee_count: '3' }] };
    if (sql.startsWith('SELECT organization_id, status FROM public.organizations')) return { rows: [{ organization_id: 'org_a', status: 'active' }] };
    if (sql.startsWith('INSERT INTO public.subscription_plans')) { if (state.planDuplicate) throw Object.assign(new Error('dup'), { code: '23505' }); return { rows: [{ plan_id: '5', plan_code: 'PRO', plan_name: 'Pro', status: 'active' }] }; }
    if (sql.startsWith('SELECT count(*) AS n FROM public.audit_logs')) return { rows: [{ n: '0' }] };
    if (sql.startsWith('SELECT a.audit_log_id')) return { rows: [] };
    if (sql.includes('platform_create_organization')) { if (state.orgDuplicate) throw Object.assign(new Error('dup'), { code: '23505' }); return { rows: [{ out_organization_id: 'org_abc123', out_admin_user_id: '77' }] }; }
    if (sql.includes('platform_assign_subscription')) { if (state.pgError !== null) throw Object.assign(new Error('fake'), { code: state.pgError }); return { rows: [{ out_subscription_id: '9' }] }; }
    if (sql.startsWith('SELECT s.status, to_char(s.end_date')) return { rows: [{ status: 'active', end_date: '2026-12-31', renewal_date: null }] };
    if (sql.includes('platform_update_subscription')) { if (state.pgError !== null) throw Object.assign(new Error('fake'), { code: state.pgError }); return { rows: [{ out_subscription_id: '9', out_status: 'active', out_start_date: '2026-01-01', out_end_date: '2027-01-31', out_renewal_date: null }] }; }
    if (sql.startsWith('SELECT status, count(*)')) return { rows: [{ status: 'active', n: '2' }] };
    if (sql.includes('AS audio_minutes') && sql.includes('LIMIT $2 OFFSET $3')) return { rows: [{ organization_id: 'org_a', company_name: 'Fake Co', status: 'active', employees: '3', storage_bytes: '1024', recordings_in_month: '2', audio_minutes: '5', recordings_without_duration: '1' }] };
    if (sql.includes('FROM public.organization_subscriptions s JOIN public.organizations o') && sql.includes('LIMIT $1 OFFSET $2')) return { rows: [{ organization_id: 'org_a', company_name: 'Fake Co', status: 'active', plan_name: 'Pro', max_employees: 5, monthly_audio_minutes: null, storage_limit_bytes: null, monthly_ai_analyses: 10, monthly_reports: null, retention_days: 30 }] };
    if (sql.startsWith('SELECT (SELECT count(*) FROM public.organizations)')) return { rows: [{ organizations_total: '4', organizations_active: '3', organizations_inactive: '0', organizations_suspended: '1', company_admins_active: '3', employees_total: '10', recordings_total: '13', recordings_this_month: '2', storage_bytes: '2048', audio_seconds_this_month: '120', recordings_without_duration_this_month: '3' }] };
    return { rows: [] };
  });
});
afterEach(() => vi.clearAllMocks());

describe('platform authentication boundary', () => {
  it('rejects a request with no token, answering 401 and touching no database', async () => {
    const res = await request(app).get('/api/platform/overview');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(mocks.withPlatformActorTransaction).not.toHaveBeenCalled();
  });

  it('rejects a TENANT token on every platform route (separate secret, issuer and audience)', async () => {
    for (const [method, path] of [['get', '/api/platform/overview'], ['get', '/api/platform/organizations'], ['patch', '/api/platform/organizations/org_a/status'],
      ['post', '/api/platform/subscription-plans'], ['get', '/api/platform/audit-logs']] as const) {
      const res = await request(app)[method](path).set('Authorization', bearer(tenantToken)).send({});
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(mocks.withPlatformActorTransaction).not.toHaveBeenCalled();
  });

  it('rejects a PLATFORM token on tenant-only routes', async () => {
    const res = await request(app).get('/api/employees').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(401);
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-SUPER_ADMIN account', { ...account, role_code: 'COMPANY_ADMIN', organization_id: 'org_a' }],
    ['a SUPER_ADMIN row that belongs to an organization', { ...account, organization_id: 'org_a' }],
    ['a suspended Super Admin', { ...account, status: 'suspended' }],
    ['an inactive Super Admin', { ...account, status: 'inactive' }],
  ])('rejects %s even with a valid platform token', async (_name, row) => {
    state.account = row;
    const res = await request(app).get('/api/platform/overview').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(401);
    expect(mocks.withPlatformActorTransaction).not.toHaveBeenCalled();
  });

  it('rejects a valid token whose account no longer exists', async () => {
    state.account = null;
    expect((await request(app).get('/api/platform/overview').set('Authorization', bearer(platformToken))).status).toBe(401);
  });

  it('answers 401 when the in-transaction actor check fails (actor suspended after the request started)', async () => {
    mocks.withPlatformActorTransaction.mockRejectedValue(new connection.PlatformActorRejectedError());
    const res = await request(app).get('/api/platform/overview').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(401);
  });

  it('answers 503 (no detail) when the connection is not the platform identity', async () => {
    mocks.withPlatformActorTransaction.mockRejectedValue(new connection.PlatformIdentityRejectedError());
    const res = await request(app).get('/api/platform/overview').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/identity|bypass|role/i);
  });
});

describe('the actor can never come from the request', () => {
  it('passes the actor of the AUTHENTICATED token to the platform transaction, whatever the query or body says', async () => {
    await request(app).get('/api/platform/overview?actor=1&userId=1').set('Authorization', bearer(platformToken)).set('X-Actor-Id', '1');
    expect(mocks.withPlatformActorTransaction.mock.calls[0]?.[0]).toBe('4242');
  });

  it('rejects an actor or user id in a body (strict schemas)', async () => {
    for (const extra of [{ actorUserId: '1' }, { userId: '1' }, { actor: '1' }, { organizationId: 'org_b' }]) {
      const res = await request(app).patch('/api/platform/organizations/org_a/status').set('Authorization', bearer(platformToken)).send({ status: 'suspended', reason: 'because', ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
    }
    expect(sqlOf().some((s) => s.startsWith('UPDATE public.organizations'))).toBe(false);
  });
});

describe('reads', () => {
  it('GET /overview returns the aggregated platform numbers', async () => {
    const res = await request(app).get('/api/platform/overview').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ organizations: { total: 4, active: 3, suspended: 1 }, employeesTotal: 10, audioMinutesThisMonth: 2, recordingsWithoutDurationThisMonth: 3, storageBytes: '2048', subscriptionsByStatus: { active: 2 } });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /organizations paginates, filters and escapes the search term (never string-built SQL)', async () => {
    const res = await request(app).get('/api/platform/organizations?q=50%25_off&status=active&page=2&pageSize=10').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 2, pageSize: 10, total: 1, items: [{ organizationId: 'org_a', employeeCount: 3 }] });
    const list = mocks.query.mock.calls.find((c) => String(c[0]).includes('LIMIT $3 OFFSET $4'));
    expect(list?.[1]).toEqual(['active', '50\\%\\_off', 10, 10]);
    expect(String(list?.[0])).not.toContain('50');
  });

  it.each([['pageSize=101'], ['page=0'], ['status=deleted'], ['unknown=1'], ['q=']])('rejects the organizations query "%s"', async (qs) => {
    const res = await request(app).get(`/api/platform/organizations?${qs}`).set('Authorization', bearer(platformToken));
    expect(res.status).toBe(400);
  });

  it('GET /settings is read-only and exposes no deployment or secret value', async () => {
    const res = await request(app).get('/api/platform/settings').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(200);
    expect(res.body.editable).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|password|postgres|redis|localhost/i);
  });

  it('GET /audit-logs filters by organization and action prefix with bound parameters', async () => {
    const res = await request(app).get('/api/platform/audit-logs?organizationId=org_a&action=platform.organization').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(200);
    const list = mocks.query.mock.calls.find((c) => String(c[0]).startsWith('SELECT a.audit_log_id'));
    expect(list?.[1]).toEqual(['org_a', 'platform.organization', 25, 0]);
    expect(sqlOf().join('\n')).not.toMatch(/ip_address|user_agent|details/);
  });

  it('GET /usage takes audio minutes from the recordings (same definition as the overview) and reports AI analyses as not tracked', async () => {
    const res = await request(app).get('/api/platform/usage?month=2026-02').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ month: '2026-02', items: [{ organizationId: 'org_a', recordingsInMonth: 2, audioMinutes: 5, recordingsWithoutDuration: 1, aiAnalyses: null }] });
    const list = mocks.query.mock.calls.find((c) => String(c[0]).includes('AS audio_minutes'));
    expect(list?.[1]).toEqual(['2026-02-01T00:00:00Z', 25, 0]);
    expect(String(list?.[0])).toContain('FROM public.call_recordings c');
    expect(sqlOf().join('\n')).not.toContain('usage_logs');
  });

  it('GET /ai-limits shows the stored limits and reports AI usage as not tracked instead of a fake 0', async () => {
    const res = await request(app).get('/api/platform/ai-limits').set('Authorization', bearer(platformToken));
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ organizationId: 'org_a', planName: 'Pro', limits: { monthlyAiAnalyses: 10, maxEmployees: 5 }, aiAnalysesUsedThisMonth: null });
    expect(sqlOf().join('\n')).not.toContain('usage_logs');
  });
});

describe('writes are audited in the same transaction', () => {
  it('PATCH /organizations/:id/status updates the row and inserts the audit row on the SAME client, in that order', async () => {
    const res = await request(app).patch('/api/platform/organizations/org_a/status').set('Authorization', bearer(platformToken)).send({ status: 'suspended', reason: 'Unpaid invoice' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ organizationId: 'org_a', previousStatus: 'active', status: 'suspended' });
    const sql = sqlOf();
    const update = sql.findIndex((s) => s.startsWith('UPDATE public.organizations'));
    const audit = sql.findIndex((s) => s.startsWith('INSERT INTO public.audit_logs'));
    expect(update).toBeGreaterThan(-1);
    expect(audit).toBeGreaterThan(update);
    expect(mocks.withPlatformActorTransaction).toHaveBeenCalledTimes(1);
    const auditCall = mocks.query.mock.calls[audit];
    expect(auditCall?.[1]?.[1]).toBe('4242');
    expect(auditCall?.[1]?.[2]).toBe('platform.organization.status_changed');
    expect(JSON.parse(String(auditCall?.[1]?.[6]))).toEqual({ from: 'active', to: 'suspended' });
  });

  it('a failing audit insert fails the request (the transaction helper then rolls the update back)', async () => {
    state.failAudit = true;
    const res = await request(app).patch('/api/platform/organizations/org_a/status').set('Authorization', bearer(platformToken)).send({ status: 'inactive', reason: 'Closed' });
    expect(res.status).toBe(500);
    expect(res.body.error?.message ?? JSON.stringify(res.body)).not.toContain('fabricated');
  });

  it('answers 409 when the status is already set, writing nothing', async () => {
    const res = await request(app).patch('/api/platform/organizations/org_a/status').set('Authorization', bearer(platformToken)).send({ status: 'active', reason: 'no change' });
    expect(res.status).toBe(409);
    expect(sqlOf().some((s) => s.startsWith('UPDATE') || s.startsWith('INSERT INTO public.audit_logs'))).toBe(false);
  });

  it.each([[{ status: 'deleted', reason: 'x' }], [{ status: 'active' }], [{ reason: 'x' }], [{ status: 'active', reason: '' }], [{ status: 'active', reason: 'x'.repeat(501) }]])('rejects the status body %j', async (body) => {
    const res = await request(app).patch('/api/platform/organizations/org_a/status').set('Authorization', bearer(platformToken)).send(body);
    expect(res.status).toBe(400);
  });

  it('rejects a malformed organization id in the path with 400 and no database access', async () => {
    const res = await request(app).get('/api/platform/organizations/..%2F..%2Fetc').set('Authorization', bearer(platformToken));
    expect([400, 404]).toContain(res.status);
    expect(sqlOf().some((s) => s.includes('FROM public.organizations o WHERE'))).toBe(false);
  });

  it('POST /subscription-plans creates the plan and its audit row; a duplicate code answers 409', async () => {
    const ok = await request(app).post('/api/platform/subscription-plans').set('Authorization', bearer(platformToken)).send({ planCode: 'PRO', planName: 'Pro', maxEmployees: 50, retentionDays: 90 });
    expect(ok.status).toBe(201);
    expect(sqlOf().filter((s) => s.startsWith('INSERT INTO public.audit_logs'))).toHaveLength(1);
    mocks.query.mockClear();
    state.planDuplicate = true;
    const dup = await request(app).post('/api/platform/subscription-plans').set('Authorization', bearer(platformToken)).send({ planCode: 'PRO', planName: 'Pro' });
    expect(dup.status).toBe(409);
    expect(sqlOf().some((s) => s.startsWith('INSERT INTO public.audit_logs'))).toBe(false);
  });

  it.each([
    [{ planCode: 'bad code!', planName: 'x' }], [{ planCode: 'P', planName: '' }], [{ planCode: 'P', planName: 'x', maxEmployees: -1 }],
    [{ planCode: 'P', planName: 'x', retentionDays: 0 }], [{ planCode: 'P', planName: 'x', status: 'deleted' }], [{ planCode: 'P', planName: 'x', extra: 1 }],
    [{ planCode: 'P', planName: 'x', storageLimitBytes: 1.5 }],
  ])('rejects the plan body %j', async (body) => {
    const res = await request(app).post('/api/platform/subscription-plans').set('Authorization', bearer(platformToken)).send(body);
    expect(res.status).toBe(400);
  });

  it('PUT /organizations/:id/subscription/limits requires a reason and at least one limit', async () => {
    for (const body of [{ maxEmployees: 5 }, { reason: 'x' }, { reason: 'x', maxEmployees: -3 }, { reason: 'x', unknown: 1 }]) {
      const res = await request(app).put('/api/platform/organizations/org_a/subscription/limits').set('Authorization', bearer(platformToken)).send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// organization creation with its first Company Admin; subscription assignment and changes (migration 020)
// ---------------------------------------------------------------------------------------------------------------------------------
const TYPED_PASSWORD = 'Typed-By-Super-Admin-123!';
const ORG_BODY = { companyName: '  Fake Trading Co  ', organizationCode: 'FAKE-TRADING', contactPerson: null, admin: { fullName: 'Fake Admin', email: ' Fake.Admin@Example.TEST ', password: TYPED_PASSWORD } };
const auditInserts = () => mocks.query.mock.calls.filter((c) => String(c[0]).startsWith('INSERT INTO public.audit_logs'));
const createCall = () => mocks.query.mock.calls.find((c) => String(c[0]).includes('platform_create_organization'));

describe('POST /organizations (organization + first Company Admin)', () => {
  it('creates both with the password typed by the Super Admin; the response carries no password and the database only ever sees its Argon2id hash', async () => {
    const res = await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send(ORG_BODY);

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ organizationId: 'org_abc123', organizationCode: 'FAKE-TRADING', companyName: 'Fake Trading Co', mustChangePassword: false,
      admin: { userId: '77', fullName: 'Fake Admin', email: 'fake.admin@example.test' } });
    expect(res.body.temporaryPassword).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(TYPED_PASSWORD);
    const params = createCall()?.[1] as string[];
    expect(params.slice(0, 5)).toEqual(['Fake Trading Co', 'FAKE-TRADING', null, 'Fake Admin', 'fake.admin@example.test']);
    expect(params[5]).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(TYPED_PASSWORD, params[5] as string)).toBe(true);   // the stored hash is of exactly the typed password
    const everything = JSON.stringify(mocks.query.mock.calls);
    expect(everything).not.toContain(TYPED_PASSWORD);   // not in any SQL parameter, not in the audit row
  });

  it('writes the audit row in the same transaction, after the creation, without any password', async () => {
    const res = await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send(ORG_BODY);

    const order = sqlOf().filter((q) => q.includes('platform_create_organization') || q.startsWith('INSERT INTO public.audit_logs'));
    expect(order[0]).toContain('platform_create_organization');
    expect(order[1]).toMatch(/^INSERT INTO public.audit_logs/);
    expect(mocks.withPlatformActorTransaction).toHaveBeenCalledTimes(1);
    const audit = auditInserts()[0]?.[1] as unknown[];
    expect(audit[0]).toBe('org_abc123');
    expect(audit[2]).toBe('platform.organization.created');
    expect(res.status).toBe(201);
    expect(JSON.stringify(audit)).not.toContain(TYPED_PASSWORD);
    expect(JSON.parse(String(audit[6]))).toEqual({ organizationCode: 'FAKE-TRADING', adminUserId: '77', mustChangePassword: false });
  });

  it('answers 409 for a duplicate organization code and audits nothing', async () => {
    state.orgDuplicate = true;
    const res = await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send(ORG_BODY);

    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe('An organization with that code already exists.');
    expect(JSON.stringify(res.body)).not.toContain(TYPED_PASSWORD);
    expect(auditInserts()).toHaveLength(0);
  });

  it('a failing audit insert fails the request (the transaction helper then rolls the creation back) and returns no password', async () => {
    state.failAudit = true;
    const res = await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send(ORG_BODY);

    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(JSON.stringify(res.body)).not.toMatch(/argon2/);
    expect(JSON.stringify(res.body)).not.toContain(TYPED_PASSWORD);
  });

  it.each([
    ['an unknown field (e.g. a chosen organization id)', { ...ORG_BODY, organizationId: 'chosen' }],
    ['an unknown admin field (e.g. a chosen role)', { ...ORG_BODY, admin: { ...ORG_BODY.admin, roleId: '3' } }],
    ['no admin password', { ...ORG_BODY, admin: { fullName: 'Fake Admin', email: 'fake.admin@example.test' } }],
    ['a password shorter than 12 characters', { ...ORG_BODY, admin: { ...ORG_BODY.admin, password: 'Short-pw-1!' } }],
    ['a password longer than 1024 bytes', { ...ORG_BODY, admin: { ...ORG_BODY.admin, password: 'a'.repeat(1025) } }],
    ['a password that is not a string', { ...ORG_BODY, admin: { ...ORG_BODY.admin, password: 123456789012 } }],
    ['a short organization code', { ...ORG_BODY, organizationCode: 'AB' }],
    ['an organization code with spaces', { ...ORG_BODY, organizationCode: 'FAKE TRADING' }],
    ['no company name', { ...ORG_BODY, companyName: '   ' }],
    ['an invalid admin email', { ...ORG_BODY, admin: { ...ORG_BODY.admin, email: 'not-an-email' } }],
    ['no admin', { companyName: 'Fake', organizationCode: 'FAKE-CODE' }],
  ])('rejects %s with 400 and calls nothing', async (_label, body) => {
    const res = await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send(body);

    expect(res.status).toBe(400);
    expect(createCall()).toBeUndefined();
  });

  it('a TENANT token and a missing token are refused (401) and nothing is created', async () => {
    const tenant = await request(app).post('/api/platform/organizations').set('Authorization', bearer(tenantToken)).send(ORG_BODY);
    const none = await request(app).post('/api/platform/organizations').send(ORG_BODY);

    expect([tenant.status, none.status]).toEqual([401, 401]);
    expect(createCall()).toBeUndefined();
  });

  it('the password is hashed exactly as typed (never trimmed) and the same password gets a different salted hash each time', async () => {
    const spaced = '  spaced password 1!  ';
    await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send({ ...ORG_BODY, admin: { ...ORG_BODY.admin, password: spaced } });
    await request(app).post('/api/platform/organizations').set('Authorization', bearer(platformToken)).send({ ...ORG_BODY, admin: { ...ORG_BODY.admin, password: spaced } });
    const hashes = mocks.query.mock.calls.filter((c) => String(c[0]).includes('platform_create_organization')).map((c) => (c[1] as string[])[5] as string);

    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
    expect(await verifyPassword(spaced, hashes[0] as string)).toBe(true);
    expect(await verifyPassword(spaced.trim(), hashes[0] as string)).toBe(false);
  });
});

describe('subscription assignment and changes', () => {
  const asPlatform = (r: request.Test) => r.set('Authorization', bearer(platformToken));

  it('POST assigns a plan: validated dates, audited in the same transaction', async () => {
    const res = await asPlatform(request(app).post('/api/platform/organizations/org_a/subscription')).send({ planId: '5', startDate: '2026-12-01', endDate: '2027-11-30', status: 'active' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ organizationId: 'org_a', subscriptionId: '9' });
    const call = mocks.query.mock.calls.find((c) => String(c[0]).includes('platform_assign_subscription'));
    expect(call?.[1]).toEqual(['org_a', '5', '2026-12-01', '2027-11-30', 'active']);
    expect(auditInserts()).toHaveLength(1);
    expect((auditInserts()[0]?.[1] as unknown[])[2]).toBe('platform.subscription.assigned');
  });

  it.each([
    ['an end date before the start date', { planId: '5', startDate: '2026-12-01', endDate: '2026-11-01' }],
    ['an impossible date', { planId: '5', startDate: '2026-02-30' }],
    ['a status other than trial or active', { planId: '5', startDate: '2026-12-01', status: 'expired' }],
    ['a plan id that is not a number', { planId: 'abc', startDate: '2026-12-01' }],
    ['an unknown field (a client-chosen limit)', { planId: '5', startDate: '2026-12-01', maxEmployees: 1 }],
  ])('POST rejects %s (400)', async (_label, body) => {
    const res = await asPlatform(request(app).post('/api/platform/organizations/org_a/subscription')).send(body);

    expect(res.status).toBe(400);
    expect(mocks.query.mock.calls.some((c) => String(c[0]).includes('platform_assign_subscription'))).toBe(false);
  });

  it.each([['23505', 409], ['P0002', 404], ['22023', 400]])('POST maps the database code %s to %i', async (code, status) => {
    state.pgError = code;
    const res = await asPlatform(request(app).post('/api/platform/organizations/org_a/subscription')).send({ planId: '5', startDate: '2026-12-01' });

    expect(res.status).toBe(status);
    expect(auditInserts()).toHaveLength(0);
  });

  it('PATCH renews / changes the status with a required reason and audits from/to values', async () => {
    const res = await asPlatform(request(app).patch('/api/platform/organizations/org_a/subscription')).send({ endDate: '2027-01-31', reason: 'Renewed for another month' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ organizationId: 'org_a', subscriptionId: '9', status: 'active', endDate: '2027-01-31' });
    const call = mocks.query.mock.calls.find((c) => String(c[0]).includes('platform_update_subscription'));
    expect(call?.[1]).toEqual(['org_a', true, '2027-01-31', false, null, null]);
    const audit = auditInserts()[0]?.[1] as unknown[];
    expect(audit[2]).toBe('platform.subscription.updated');
    expect(audit[5]).toBe('Renewed for another month');
    expect(JSON.parse(String(audit[6]))).toMatchObject({ statusFrom: 'active', statusTo: 'active', endDateFrom: '2026-12-31', endDateTo: '2027-01-31' });
  });

  it.each([
    ['no reason', { endDate: '2027-01-31' }],
    ['nothing to change', { reason: 'x' }],
    ['a status that cannot be set (trial)', { status: 'trial', reason: 'x' }],
    ['an unknown field', { status: 'cancelled', reason: 'x', planId: '5' }],
  ])('PATCH rejects %s (400)', async (_label, body) => {
    const res = await asPlatform(request(app).patch('/api/platform/organizations/org_a/subscription')).send(body);

    expect(res.status).toBe(400);
  });

  it('PATCH answers 409 for a status transition the database refuses (23514) and audits nothing', async () => {
    state.pgError = '23514';
    const res = await asPlatform(request(app).patch('/api/platform/organizations/org_a/subscription')).send({ status: 'active', reason: 'try to revive' });

    expect(res.status).toBe(409);
    expect(auditInserts()).toHaveLength(0);
  });

  it('a tenant token cannot assign or change a subscription (401)', async () => {
    const a = await request(app).post('/api/platform/organizations/org_a/subscription').set('Authorization', bearer(tenantToken)).send({ planId: '5', startDate: '2026-12-01' });
    const b = await request(app).patch('/api/platform/organizations/org_a/subscription').set('Authorization', bearer(tenantToken)).send({ status: 'cancelled', reason: 'x' });

    expect([a.status, b.status]).toEqual([401, 401]);
  });
});
