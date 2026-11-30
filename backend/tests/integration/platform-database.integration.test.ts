/**
 * Super Admin database layer, end to end against a DISPOSABLE PostgreSQL 18 instance (designs D7, D8, D9, D10):
 * the real pools (including the connect-time login-identity checks), the real verified-actor transaction, the real
 * repository SQL, the real column-level grants of migration 019 and the real audit trigger of migration 018.
 *
 * Opt-in: runs only when AICIP_PLATFORM_DB_TESTS=platform_rehearsal AND the connection target is a loopback host on a port other
 * than 5432 AND DB_NAME is platform_rehearsal. A normal `npm test` skips the whole file and opens no connection. The rehearsal
 * harness (database/verification/platform_rehearsal/run.mjs) builds the instance, the fixtures and the environment, runs this file,
 * and tears everything down. It reads no .env file; nothing is printed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const EXPECTED_DATABASE = 'platform_rehearsal';
const ENABLED =
  process.env['AICIP_PLATFORM_DB_TESTS'] === EXPECTED_DATABASE &&
  process.env['DB_NAME'] === EXPECTED_DATABASE &&
  ['127.0.0.1', 'localhost'].includes(process.env['DB_HOST'] ?? '') &&
  process.env['DB_PORT'] !== undefined && process.env['DB_PORT'] !== '5432';

type Connection = typeof import('../../src/database/connection.js');
type Repository = typeof import('../../src/modules/platform/platform.repository.js');
let connection: Connection;
let repo: Repository;
let SUPER_ID = '';       // an active SUPER_ADMIN (fixture)
let SUSPENDED_ID = '';   // a suspended SUPER_ADMIN (fixture)
let COMPANY_ADMIN_ID = ''; // a COMPANY_ADMIN of uuidtest_org_a (seed)
const META = { ipAddress: null, userAgent: 'integration-test' } as const;
const actorOf = (id: string) => connection.platformActorFromVerifiedUserId(id);

async function expectDenied(sql: string, params: unknown[] = []): Promise<void> {
  let error: unknown;
  try {
    await connection.withPlatformActorTransaction(actorOf(SUPER_ID), async (c) => { await c.query(sql, params); });
  } catch (e: unknown) { error = e; }
  expect(error, `should be refused: ${sql}`).toBeDefined();
  expect((error as { code?: string }).code, sql).toBe('42501');
}

describe.skipIf(!ENABLED)('platform database layer (disposable PostgreSQL 18)', () => {
  beforeAll(async () => {
    connection = await import('../../src/database/connection.js');
    repo = await import('../../src/modules/platform/platform.repository.js');
    const ids = await connection.withPlatformTransaction(async (c) => (await c.query<{ email: string; user_id: string }>(
      'SELECT u.email, u.user_id::text AS user_id FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = $1 OR u.email = $2 ORDER BY u.user_id',
      ['SUPER_ADMIN', 'uuid.admin.a@example.test'])).rows);
    SUPER_ID = ids.find((r) => r.email === 'it.super@example.test')?.user_id ?? '';
    SUSPENDED_ID = ids.find((r) => r.email === 'it.suspended@example.test')?.user_id ?? '';
    COMPANY_ADMIN_ID = ids.find((r) => r.email === 'uuid.admin.a@example.test')?.user_id ?? '';
    expect([SUPER_ID, SUSPENDED_ID, COMPANY_ADMIN_ID].every((v) => v !== '')).toBe(true);
  });
  afterAll(async () => { await connection?.closeDatabasePools(); });

  describe('D10: the verified actor transaction', () => {
    it('runs as the platform login, the database confirms the platform identity, and the actor setting is transaction-local', async () => {
      const inside = await connection.withPlatformActorTransaction(actorOf(SUPER_ID), async (c) =>
        (await c.query<Record<string, unknown>>("SELECT current_user AS cu, session_user AS su, public.app_is_platform_identity() AS p, current_setting('app.current_user_id') AS actor")).rows[0]);
      expect(inside).toMatchObject({ p: true, actor: SUPER_ID });
      expect(inside?.['cu']).toBe(inside?.['su']);
      // the same pooled connection is reused: the previous actor must not survive the transaction
      for (let i = 0; i < 4; i += 1) {
        const after = await connection.withPlatformTransaction(async (c) => (await c.query<{ actor: string | null }>("SELECT NULLIF(current_setting('app.current_user_id', true), '') AS actor")).rows[0]);
        expect(after?.actor ?? null).toBeNull();
      }
    });

    it('rejects a company admin, an unknown user and a suspended Super Admin as actors', async () => {
      for (const id of [COMPANY_ADMIN_ID, '987654321', SUSPENDED_ID]) {
        await expect(connection.withPlatformActorTransaction(actorOf(id), async () => 'never')).rejects.toBeInstanceOf(connection.PlatformActorRejectedError);
      }
    });

    it('a forged audit actor is refused by the database: the audit row must name the verified actor', async () => {
      const before = (await repo.listAuditLogs(actorOf(SUPER_ID), { page: 1, pageSize: 1 })).total;
      await expect(connection.withPlatformActorTransaction(actorOf(SUPER_ID), async (c) => {
        await repo.insertPlatformAudit(c, actorOf(COMPANY_ADMIN_ID), { organizationId: null, action: 'platform.forged', entityType: 'user', entityId: '1', description: 'x', details: {} }, META);
      })).rejects.toMatchObject({ code: '42501' });
      expect((await repo.listAuditLogs(actorOf(SUPER_ID), { page: 1, pageSize: 1 })).total).toBe(before);
    });

    it('a failed audit write rolls the business change back (atomicity)', async () => {
      const org = 'uuidtest_org_b';
      const status = async () => (await repo.getOrganization(actorOf(SUPER_ID), org)).status;
      const before = await status();
      await expect(connection.withPlatformActorTransaction(actorOf(SUPER_ID), async (c) => {
        await c.query("UPDATE public.organizations SET status = 'suspended', updated_at = now() WHERE organization_id = $1", [org]);
        await repo.insertPlatformAudit(c, actorOf(SUPER_ID), { organizationId: org, action: 'Not A Valid Action!', entityType: 'organization', entityId: org, description: 'x', details: {} }, META);
      })).rejects.toBeDefined();
      expect(await status()).toBe(before);
    });

    it('a login that is not the platform identity cannot serve as the platform pool', async () => {
      vi.resetModules();
      vi.stubEnv('DB_PLATFORM_USER', 'verifier_nb');
      vi.stubEnv('DB_PLATFORM_PASSWORD', process.env['AICIP_VERIFIER_NB_PASSWORD'] ?? 'missing');
      const isolated = await import('../../src/database/connection.js');
      await expect(isolated.withPlatformActorTransaction(isolated.platformActorFromVerifiedUserId(SUPER_ID), async () => 'never')).rejects.toBeInstanceOf(isolated.DatabaseConfigurationError);
      await isolated.closeDatabasePools();
      vi.unstubAllEnvs();
    });
  });

  describe('D7: tenant and platform identities are different things in the database', () => {
    it('a tenant login cannot write a platform-level audit row (organization_id NULL) or a system event', async () => {
      const ctx = { organizationId: 'uuidtest_org_a', userId: COMPANY_ADMIN_ID, roleCode: 'COMPANY_ADMIN' } as never;
      await expect(connection.withTenantTransaction(ctx, async (c) => {
        await c.query("INSERT INTO public.audit_logs (organization_id, actor_type, action) VALUES (NULL, 'system', 'tenant.attempt')");
      })).rejects.toMatchObject({ code: '42501' });
      await expect(connection.withTenantTransaction(ctx, async (c) => {
        await c.query("INSERT INTO public.audit_logs (organization_id, actor_type, action) VALUES ('uuidtest_org_a', 'system', 'tenant.attempt')");
      })).rejects.toMatchObject({ code: '42501' });
    });

    it('cross-tenant reads: the platform sees every organization, the tenant login only its own (RLS unchanged)', async () => {
      const overview = await repo.getOverview(actorOf(SUPER_ID));
      expect(overview.employeesTotal).toBeGreaterThanOrEqual(10);
      const tenantEmployees = await connection.withTenantTransaction({ organizationId: 'uuidtest_org_a', userId: COMPANY_ADMIN_ID, roleCode: 'COMPANY_ADMIN' } as never,
        async (c) => Number((await c.query<{ n: string }>('SELECT count(*) AS n FROM public.employees')).rows[0]?.n));
      expect(tenantEmployees).toBe(7);
      expect(tenantEmployees).toBeLessThan(overview.employeesTotal);
    });
  });

  describe('D9: the platform login holds only the granted privileges', () => {
    const denied: [string, string, unknown[]?][] = [
      ['password hash', 'SELECT password_hash FROM public.users', []],
      ['user phone', 'SELECT phone FROM public.users', []],
      ['user profile write', "UPDATE public.users SET full_name = 'x'", []],
      ['organization create', "INSERT INTO public.organizations (organization_id, company_name, organization_code) VALUES ('x1', 'X', 'X1')", []],
      ['organization delete', 'DELETE FROM public.organizations', []],
      ['organization profile edit', "UPDATE public.organizations SET company_name = 'x'", []],
      ['recording storage key', 'SELECT storage_key FROM public.call_recordings', []],
      ['recording write', "UPDATE public.call_recordings SET upload_status = 'failed'", []],
      ['recording metadata', 'SELECT 1 FROM public.recording_metadata', []],
      ['employee write', "INSERT INTO public.employees (organization_id, employee_code, full_name) VALUES ('uuidtest_org_a', 'ZZ-1', 'Z')", []],
      ['employee personal data', 'SELECT full_name FROM public.employees', []],
      ['notifications', 'SELECT 1 FROM public.notifications', []],
      ['usage write', "INSERT INTO public.usage_logs (organization_id, usage_type, quantity, unit) VALUES ('uuidtest_org_a', 'ai_analysis', 1, 'count')", []],
      ['plan code edit', "UPDATE public.subscription_plans SET plan_code = 'zzz'", []],
      ['subscription status edit', "UPDATE public.organization_subscriptions SET status = 'active'", []],
      ['subscription create', "INSERT INTO public.organization_subscriptions (organization_id, plan_id, status, start_date) VALUES ('uuidtest_org_b', 1, 'trial', current_date)", []],
      ['audit details', 'SELECT details FROM public.audit_logs', []],
      ['audit ip address', 'SELECT ip_address FROM public.audit_logs', []],
      ['audit update', "UPDATE public.audit_logs SET description = 'x'", []],
      ['audit delete', 'DELETE FROM public.audit_logs', []],
      ['role permissions', 'SELECT 1 FROM public.role_permissions', []],
      ['department data', 'SELECT 1 FROM public.departments', []],
    ];
    it.each(denied)('is refused: %s', async (_label, sql, params) => { await expectDenied(sql, params ?? []); });

    it('can run every query the repository uses (the grants cover exactly the endpoints)', async () => {
      const actor = actorOf(SUPER_ID);
      await repo.getOverview(actor);
      await repo.listOrganizations(actor, { page: 1, pageSize: 10 });
      await repo.listCompanyAdmins(actor, { page: 1, pageSize: 10 });
      await repo.listPlans(actor);
      await repo.listAiLimits(actor, { page: 1, pageSize: 10 });
      await repo.getUsage(actor, { page: 1, pageSize: 10 });
      await repo.listAuditLogs(actor, { page: 1, pageSize: 10 });
    });
  });

  describe('repository behaviour on real data', () => {
    it('lists, filters and paginates organizations; the search term is matched literally', async () => {
      const actor = actorOf(SUPER_ID);
      const all = await repo.listOrganizations(actor, { page: 1, pageSize: 100 });
      expect(all.items.map((o) => o.organizationId)).toEqual(expect.arrayContaining(['uuidtest_org_a', 'uuidtest_org_b']));
      const one = await repo.listOrganizations(actor, { page: 1, pageSize: 1 });
      expect(one.items).toHaveLength(1);
      expect(one.total).toBe(all.total);
      expect((await repo.listOrganizations(actor, { page: 1, pageSize: 10, q: '%' })).total).toBe(0);
      expect((await repo.listOrganizations(actor, { page: 1, pageSize: 10, q: 'UUID Test Org A' })).items[0]?.organizationId).toBe('uuidtest_org_a');
    });

    it('shows an organization with its company admins, subscription and usage, and answers 404 for an unknown one', async () => {
      const org = await repo.getOrganization(actorOf(SUPER_ID), 'uuidtest_org_a');
      expect(org.companyAdmins.map((a) => a.userId)).toContain(COMPANY_ADMIN_ID);
      expect(JSON.stringify(org)).not.toMatch(/password|hash/i);
      expect(org.subscription?.plan.planCode).toBe('IT-FIXTURE');
      await expect(repo.getOrganization(actorOf(SUPER_ID), 'no_such_org')).rejects.toMatchObject({ statusCode: 404 });
    });

    it('changes an organization status with an audit row naming the verified actor; repeating it is a 409', async () => {
      const actor = actorOf(SUPER_ID);
      const r = await repo.changeOrganizationStatus(actor, 'uuidtest_org_b', { status: 'suspended', reason: 'integration test' }, META);
      expect(r).toMatchObject({ previousStatus: 'active', status: 'suspended' });
      await expect(repo.changeOrganizationStatus(actor, 'uuidtest_org_b', { status: 'suspended', reason: 'again' }, META)).rejects.toMatchObject({ statusCode: 409 });
      const logs = await repo.listAuditLogs(actor, { page: 1, pageSize: 5, organizationId: 'uuidtest_org_b', action: 'platform.organization' });
      expect(logs.items[0]).toMatchObject({ action: 'platform.organization.status_changed', userId: SUPER_ID, actorType: 'user', entityId: 'uuidtest_org_b' });
      await repo.changeOrganizationStatus(actor, 'uuidtest_org_b', { status: 'active', reason: 'restore' }, META);
    });

    it('suspends and restores a company admin with an audit row', async () => {
      const actor = actorOf(SUPER_ID);
      await repo.changeCompanyAdminStatus(actor, COMPANY_ADMIN_ID, { status: 'suspended', reason: 'integration test' }, META);
      expect((await repo.listCompanyAdmins(actor, { page: 1, pageSize: 10, status: 'suspended' })).items.map((a) => a.userId)).toContain(COMPANY_ADMIN_ID);
      await repo.changeCompanyAdminStatus(actor, COMPANY_ADMIN_ID, { status: 'active', reason: 'restore' }, META);
      expect((await repo.listAuditLogs(actor, { page: 1, pageSize: 10, action: 'platform.company_admin' })).total).toBeGreaterThanOrEqual(2);
    });

    it('creates, edits and lists plans; a duplicate code is a 409', async () => {
      const actor = actorOf(SUPER_ID);
      const created = await repo.createPlan(actor, { planCode: 'IT-PLAN-1', planName: 'IT Plan', status: 'active', maxEmployees: 5, retentionDays: 30 }, META);
      expect(created.limits).toMatchObject({ maxEmployees: 5, retentionDays: 30 });
      await expect(repo.createPlan(actor, { planCode: 'IT-PLAN-1', planName: 'IT Plan', status: 'active' }, META)).rejects.toMatchObject({ statusCode: 409 });
      const updated = await repo.updatePlan(actor, created.planId, { planName: 'IT Plan 2', status: 'retired', maxEmployees: null }, META);
      expect(updated).toMatchObject({ planName: 'IT Plan 2', status: 'retired' });
      expect(updated.limits.maxEmployees).toBeNull();
      expect((await repo.listPlans(actor)).map((p) => p.planCode)).toContain('IT-PLAN-1');
      await expect(repo.updatePlan(actor, '999999', { planName: 'x' }, META)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('updates subscription limits (audited with before and after); no current subscription is a 404', async () => {
      const actor = actorOf(SUPER_ID);
      const r = await repo.updateSubscriptionLimits(actor, 'uuidtest_org_a', { monthlyAiAnalyses: 123, retentionDays: 45, reason: 'integration test' }, META);
      expect(r.limits).toMatchObject({ monthlyAiAnalyses: 123, retentionDays: 45 });
      const logs = await repo.listAuditLogs(actor, { page: 1, pageSize: 3, action: 'platform.subscription_limits' });
      expect(logs.items[0]?.action).toBe('platform.subscription_limits.updated');
      await expect(repo.updateSubscriptionLimits(actor, 'uuidtest_org_b', { maxEmployees: 1, reason: 'no subscription' }, META)).rejects.toMatchObject({ statusCode: 404 });
      expect((await repo.listAiLimits(actor, { page: 1, pageSize: 10 })).items.find((i) => i.organizationId === 'uuidtest_org_a')?.limits.monthlyAiAnalyses).toBe(123);
    });

    it('the usage listing covers every organization for the requested month', async () => {
      const u = await repo.getUsage(actorOf(SUPER_ID), { page: 1, pageSize: 100, month: '2026-02' });
      expect(u.month).toBe('2026-02');
      expect(u.items.map((i) => i.organizationId)).toEqual(expect.arrayContaining(['uuidtest_org_a', 'uuidtest_org_b']));
    });

    it('the usage listing reports audio from the recordings and AI analyses as not tracked (no usage_logs read)', async () => {
      const u = await repo.getUsage(actorOf(SUPER_ID), { page: 1, pageSize: 100 });
      for (const item of u.items) { expect(item.aiAnalyses).toBeNull(); expect(Number.isFinite(item.audioMinutes)).toBe(true); }
      const limits = await repo.listAiLimits(actorOf(SUPER_ID), { page: 1, pageSize: 100 });
      for (const item of limits.items) expect(item.aiAnalysesUsedThisMonth).toBeNull();
    });
  });

  describe('plan limit on employees (real tenant role, forced RLS, real subscription row)', () => {
    const ctx = () => ({ organizationId: 'uuidtest_org_a', userId: COMPANY_ADMIN_ID, roleCode: 'COMPANY_ADMIN' }) as never;
    const activeCount = (): Promise<number> => connection.withTenantTransaction(ctx(), async (c) =>
      Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM public.employees WHERE employment_status = 'active'")).rows[0]?.n));
    const setLimit = (n: number | null) => repo.updateSubscriptionLimits(actorOf(SUPER_ID), 'uuidtest_org_a', { maxEmployees: n, reason: 'integration test' }, META);
    const person = (n: number) => ({ fullName: `Limit Test ${n}`, email: `limit.test.${n}@example.test`, employeeCode: `LIM-${n}`, password: 'Fake-Integration-Password-1!', roleCode: 'EMPLOYEE' as const, departmentId: null, managerEmployeeId: null, designation: null, joiningDate: null });
    let employees: typeof import('../../src/modules/employees/employees.service.js');
    let employeesConnection: Connection;
    beforeAll(async () => {
      // An earlier test resets the module registry and closes its own isolated pools, so the service is loaded together with its OWN
      // connection module (fresh pools, closed again below) instead of picking up that closed instance.
      vi.resetModules();
      employeesConnection = await import('../../src/database/connection.js');
      employees = await import('../../src/modules/employees/employees.service.js');
    });
    afterAll(async () => { await setLimit(20); await employeesConnection?.closeDatabasePools(); }); // fixture limit restored

    it('the tenant role reads only its own organization subscription limit', async () => {
      const own = await connection.withTenantTransaction(ctx(), async (c) => (await c.query(employees.EMPLOYEE_LIMIT_SQL, ['uuidtest_org_a'])).rows);
      expect(own).toHaveLength(1);
      const other = await connection.withTenantTransaction(ctx(), async (c) => (await c.query(employees.EMPLOYEE_LIMIT_SQL, ['uuidtest_org_b'])).rows);
      expect(other).toHaveLength(0);
    });

    it('refuses a new employee at the limit, allows one below it, and refuses again at the new limit', async () => {
      const active = await activeCount();
      await setLimit(active);
      await expect(employees.createEmployee(ctx(), person(1))).rejects.toMatchObject({ reason: 'limit_reached' });
      expect(await activeCount()).toBe(active);
      await setLimit(active + 1);
      await expect(employees.createEmployee(ctx(), person(2))).resolves.toMatchObject({ employeeCode: 'LIM-2' });
      await expect(employees.createEmployee(ctx(), person(3))).rejects.toMatchObject({ reason: 'limit_reached' });
      expect(await activeCount()).toBe(active + 1);
    });

    it('concurrent creates with room for one: exactly one succeeds, never more than the limit', async () => {
      const active = await activeCount();
      await setLimit(active + 1);
      const results = await Promise.allSettled([4, 5, 6].map((n) => employees.createEmployee(ctx(), person(n))));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected' && (r.reason as { reason?: string }).reason === 'limit_reached')).toHaveLength(2);
      expect(await activeCount()).toBe(active + 1);
    });

    it('lowering the limit below the headcount deletes nothing and only blocks new employees', async () => {
      const before = await activeCount();
      await setLimit(1);
      expect(await activeCount()).toBe(before);
      await expect(employees.createEmployee(ctx(), person(7))).rejects.toMatchObject({ reason: 'limit_reached' });
    });

    it('a NULL limit means unlimited', async () => {
      await setLimit(null);
      await expect(employees.createEmployee(ctx(), person(8))).resolves.toMatchObject({ employeeCode: 'LIM-8' });
    });
  });

  describe('plan storage limit on uploads (real tenant role, forced RLS, real subscription row)', () => {
    const ctx = () => ({ organizationId: 'uuidtest_org_a', userId: uploaderId, roleCode: 'EMPLOYEE' }) as never;
    let recordings: typeof import('../../src/modules/recordings/recordings.service.js');
    let recordingsConnection: Connection;
    let uploaderId = ''; let categoryId = ''; let productId = '';
    const setStorage = (n: number | null) => repo.updateSubscriptionLimits(actorOf(SUPER_ID), 'uuidtest_org_a', { storageLimitBytes: n, reason: 'integration test' }, META);
    const usedBytes = async (): Promise<bigint> => BigInt(String((await connection.withTenantTransaction(ctx(), async (c) =>
      (await c.query(recordings.STORAGE_LIMIT_SQL, ['uuidtest_org_a'])).rows))[0]?.['used_bytes'] ?? '0'));
    const sizes = new Map<string, number>();
    const store = (failPut = false) => ({
      target: { provider: 'rustfs', bucket: 'it-bucket' },
      putRecordingObject: async (input: { key: string; sizeBytes: number }) => {
        if (failPut) throw new Error('fake storage failure');
        sizes.set(input.key, input.sizeBytes);
        return { provider: 'rustfs', bucket: 'it-bucket', key: input.key, sizeBytes: input.sizeBytes };
      },
      headRecordingObject: async (_organizationId: string, key: string) => ({ sizeBytes: sizes.get(key) ?? -1, contentType: 'audio/wav' }),
      deleteRecordingObject: async () => undefined,
    });
    const upload = (n: number, bytes: number, failPut = false, durationSeconds?: number) => recordings.uploadRecording(ctx(), {
      fields: { recordingDate: '2026-11-24', categoryId, productServiceId: productId, customerReference: null, callOutcome: null },
      file: { path: '/unused', originalFilename: `limit-${n}.wav`, extension: 'wav', mimeType: 'audio/wav', sizeBytes: bytes, sha256: n.toString(16).padStart(64, '0') },
      durationSeconds,
    } as never, store(failPut) as never);

    beforeAll(async () => {
      vi.resetModules(); // see the employee-limit block: load the service with its own connection module
      recordingsConnection = await import('../../src/database/connection.js');
      recordings = await import('../../src/modules/recordings/recordings.service.js');
      const admin = { organizationId: 'uuidtest_org_a', userId: COMPANY_ADMIN_ID, roleCode: 'COMPANY_ADMIN' } as never;
      const ids = await connection.withTenantTransaction(admin, async (c) => (await c.query<Record<string, string>>(
        "SELECT (SELECT e.user_id::text FROM public.employees e WHERE e.user_id IS NOT NULL AND e.employment_status = 'active' ORDER BY e.employee_id LIMIT 1) AS u, " +
        "(SELECT min(category_id)::text FROM public.call_categories WHERE status = 'active') AS c, (SELECT min(product_service_id)::text FROM public.product_services WHERE status = 'active') AS p")).rows[0]);
      uploaderId = ids?.['u'] ?? ''; categoryId = ids?.['c'] ?? ''; productId = ids?.['p'] ?? '';
      expect([uploaderId, categoryId, productId].every((v) => v !== '')).toBe(true);
    });
    afterAll(async () => { await setStorage(null); await recordingsConnection?.closeDatabasePools(); }); // fixture: no storage limit

    it('allows uploads while there is room (a file that exactly fills the limit passes) and refuses the one that does not fit', async () => {
      const used = await usedBytes();
      await setStorage(Number(used) + 1000);
      await expect(upload(101, 600)).resolves.toMatchObject({ uploadStatus: 'uploaded' });
      await expect(upload(102, 600)).rejects.toMatchObject({ name: 'StorageLimitExceededError' });
      await expect(upload(103, 400)).resolves.toMatchObject({ uploadStatus: 'uploaded' });
      expect(await usedBytes()).toBe(used + 1000n);
      await expect(upload(104, 1)).rejects.toMatchObject({ name: 'StorageLimitExceededError' });
    });

    it('concurrent uploads with room for one: exactly one succeeds, never more than the limit', async () => {
      const used = await usedBytes();
      await setStorage(Number(used) + 1500);
      const results = await Promise.allSettled([111, 112, 113].map((n) => upload(n, 1000)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected' && (r.reason as { name?: string }).name === 'StorageLimitExceededError')).toHaveLength(2);
      expect(await usedBytes()).toBe(used + 1000n);
    });

    it('a failed upload (storage error) does not count against the limit', async () => {
      const used = await usedBytes();
      await setStorage(Number(used) + 500);
      await expect(upload(121, 400, true)).rejects.toThrow('fake storage failure');
      expect(await usedBytes()).toBe(used);
      await expect(upload(122, 500)).resolves.toMatchObject({ uploadStatus: 'uploaded' });
    });

    it('lowering the limit below the usage deletes nothing and only blocks new uploads', async () => {
      const used = await usedBytes();
      await setStorage(1);
      expect(await usedBytes()).toBe(used);
      await expect(upload(131, 10)).rejects.toMatchObject({ name: 'StorageLimitExceededError' });
    });

    it('stores the measured duration with the row; the platform usage adds it up and counts recordings without a length separately', async () => {
      await setStorage(null);
      const find = async () => (await repo.getUsage(actorOf(SUPER_ID), { page: 1, pageSize: 100 })).items.find((i) => i.organizationId === 'uuidtest_org_a');
      const before = await find();
      await upload(151, 1000, false, 120);
      await upload(152, 1000);
      const after = await find();
      expect(after?.audioMinutes).toBe((before?.audioMinutes ?? 0) + 2);
      expect(after?.recordingsWithoutDuration).toBe((before?.recordingsWithoutDuration ?? 0) + 1);
      expect((await repo.getOverview(actorOf(SUPER_ID))).recordingsWithoutDurationThisMonth).toBeGreaterThanOrEqual(1);
    });

    it('a NULL limit means unlimited', async () => {
      await setStorage(null);
      await expect(upload(141, 5000)).resolves.toMatchObject({ uploadStatus: 'uploaded' });
    });
  });

  describe('organization + first Company Admin and subscriptions (migration 020, restricted SECURITY DEFINER functions)', () => {
    let hash = '';
    let created: { organizationId: string; admin: { userId: string } } | undefined;
    const utcDay = (offset: number): string => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const input = (code: string, email: string, passwordHash = hash) => ({ companyName: `IT ${code}`, organizationCode: code, contactPerson: null, adminFullName: 'IT Admin', adminEmail: email, adminPasswordHash: passwordHash });
    const tenantOf = (organizationId: string, userId: string) => ({ organizationId, userId, roleCode: 'COMPANY_ADMIN' }) as never;
    const orgsWithCode = async (code: string) => (await repo.listOrganizations(actorOf(SUPER_ID), { page: 1, pageSize: 100, q: code })).items.filter((o) => o.organizationCode.toLowerCase() === code.toLowerCase());
    const sqlCode = async (sql: string, params: unknown[]): Promise<string | undefined> => {
      try { await connection.withPlatformActorTransaction(actorOf(SUPER_ID), async (c) => { await c.query(sql, params); }); return undefined; } catch (e: unknown) { return (e as { code?: string }).code; }
    };

    beforeAll(async () => { hash = await (await import('../../src/modules/auth/password.service.js')).hashPassword('Fake-Integration-Temp-1!'); });

    it('creates the organization and its first Company Admin together; the admin must change the password and is visible to its own tenant only', async () => {
      created = await repo.createOrganization(actorOf(SUPER_ID), input('IT-PROV-1', 'it.prov.admin@example.test'), META);
      expect(created.organizationId).toMatch(/^org_[0-9a-f]{24}$/);
      const detail = await repo.getOrganization(actorOf(SUPER_ID), created.organizationId);
      expect(detail).toMatchObject({ companyName: 'IT IT-PROV-1', organizationCode: 'IT-PROV-1', status: 'active', subscription: null });
      expect(detail.companyAdmins).toHaveLength(1);
      expect(detail.companyAdmins[0]).toMatchObject({ email: 'it.prov.admin@example.test', status: 'active' });
      const own = await connection.withTenantTransaction(tenantOf(created.organizationId, created.admin.userId), async (c) =>
        (await c.query<Record<string, unknown>>('SELECT must_change_password, left(password_hash, 9) AS prefix, (SELECT count(*) FROM public.users) AS visible, (SELECT count(*) FROM public.employees) AS employees FROM public.users WHERE user_id = $1', [created?.admin.userId])).rows[0]);
      expect(own).toMatchObject({ must_change_password: false, prefix: '$argon2id', visible: '1', employees: '0' });
      const logs = await repo.listAuditLogs(actorOf(SUPER_ID), { page: 1, pageSize: 10, organizationId: created.organizationId });
      expect(logs.items.map((i) => i.action)).toContain('platform.organization.created');
    });

    it('a duplicate organization code, in any letter case, is refused with 409 and creates nothing', async () => {
      await expect(repo.createOrganization(actorOf(SUPER_ID), input('it-prov-1', 'someone.else@example.test'), META)).rejects.toMatchObject({ statusCode: 409 });
      expect(await orgsWithCode('IT-PROV-1')).toHaveLength(1);
      expect((await repo.listCompanyAdmins(actorOf(SUPER_ID), { page: 1, pageSize: 10, q: 'someone.else@example.test' })).items).toHaveLength(0);
    });

    it('is ATOMIC: when the audit row cannot be written, the organization and the administrator are rolled back too', async () => {
      await expect(repo.createOrganization(actorOf(SUPER_ID), input('IT-PROV-ATOMIC', 'it.atomic.admin@example.test'), { ipAddress: 'not-an-ip-address', userAgent: 'it' })).rejects.toBeDefined();
      expect(await orgsWithCode('IT-PROV-ATOMIC')).toHaveLength(0);
      expect((await repo.listCompanyAdmins(actorOf(SUPER_ID), { page: 1, pageSize: 10, q: 'it.atomic.admin@example.test' })).items).toHaveLength(0);
    });

    it('is atomic when the caller aborts after the function returned', async () => {
      await expect(connection.withPlatformActorTransaction(actorOf(SUPER_ID), async (c) => {
        await c.query('SELECT * FROM public.platform_create_organization($1, $2, NULL, $3, $4, $5)', ['IT Abort', 'IT-PROV-ABORT', 'IT Admin', 'it.abort.admin@example.test', hash]);
        throw new Error('fabricated failure after creation');
      })).rejects.toThrow('fabricated failure');
      expect(await orgsWithCode('IT-PROV-ABORT')).toHaveLength(0);
    });

    it.each([
      ['an invalid email', ['IT Bad', 'IT-PROV-BAD1', 'IT Admin', 'not-an-email']],
      ['a too-short organization code', ['IT Bad', 'AB', 'IT Admin', 'bad2@example.test']],
      ['an organization code with spaces', ['IT Bad', 'IT PROV BAD', 'IT Admin', 'bad3@example.test']],
      ['an empty company name', ['   ', 'IT-PROV-BAD4', 'IT Admin', 'bad4@example.test']],
    ])('the database itself refuses %s (22023), defence in depth', async (_label, [name, code, admin, email]) => {
      expect(await sqlCode('SELECT * FROM public.platform_create_organization($1, $2, NULL, $3, $4, $5)', [name, code, admin, email, hash])).toBe('22023');
    });

    it('the database refuses a password that is not an Argon2id hash (22023): a plain password can never be stored', async () => {
      expect(await sqlCode('SELECT * FROM public.platform_create_organization($1, $2, NULL, $3, $4, $5)', ['IT Plain', 'IT-PROV-PLAIN', 'IT Admin', 'plain@example.test', 'Fake-Plain-Password-1!'])).toBe('22023');
      expect(await orgsWithCode('IT-PROV-PLAIN')).toHaveLength(0);
    });

    it('only the platform login can call the functions; the platform login still has no INSERT right and no access to password hashes', async () => {
      const tenantCall = connection.withTenantTransaction(tenantOf('uuidtest_org_a', COMPANY_ADMIN_ID), async (c) => { await c.query("SELECT * FROM public.platform_create_organization('X', 'XYZ-1', NULL, 'N', 'n@example.test', '$argon2id$v=19$fake')"); });
      await expect(tenantCall).rejects.toMatchObject({ code: '42501' });
      await expectDenied("INSERT INTO public.organizations (organization_id, company_name, organization_code) VALUES ('org_direct', 'Direct', 'DIRECT-1')");
      await expectDenied("INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash) VALUES ('uuidtest_org_a', 1, 'D', 'd@example.test', 'x')");
      await expectDenied('SELECT password_hash FROM public.users');
      await expectDenied('SELECT must_change_password FROM public.users');
    });

    it('assigns a plan: the limits are a SNAPSHOT of the plan, dates are plain dates, a second current subscription is refused, unknown organization or retired plan give 404', async () => {
      const plan = (await repo.listPlans(actorOf(SUPER_ID))).find((x) => x.planCode === 'IT-FIXTURE');
      expect(plan).toBeDefined();
      const sub = await repo.assignSubscription(actorOf(SUPER_ID), 'uuidtest_org_b', { planId: plan?.planId ?? '', startDate: utcDay(-5), endDate: utcDay(5), status: 'active' }, META);
      const detail = await repo.getOrganization(actorOf(SUPER_ID), 'uuidtest_org_b');
      expect(detail.subscription).toMatchObject({ subscriptionId: sub.subscriptionId, status: 'active', startDate: utcDay(-5), endDate: utcDay(5), renewalDate: null, plan: { planCode: 'IT-FIXTURE' } });
      expect(detail.subscription?.limits).toEqual(plan?.limits);
      await expect(repo.assignSubscription(actorOf(SUPER_ID), 'uuidtest_org_b', { planId: plan?.planId ?? '', startDate: utcDay(0), status: 'active' }, META)).rejects.toMatchObject({ statusCode: 409 });
      await expect(repo.assignSubscription(actorOf(SUPER_ID), 'org_does_not_exist', { planId: plan?.planId ?? '', startDate: utcDay(0), status: 'active' }, META)).rejects.toMatchObject({ statusCode: 404 });
      const retired = await repo.createPlan(actorOf(SUPER_ID), { planCode: 'IT-RETIRED', planName: 'IT retired', status: 'retired' }, META);
      await expect(repo.assignSubscription(actorOf(SUPER_ID), created?.organizationId ?? '', { planId: retired.planId, startDate: utcDay(0), status: 'active' }, META)).rejects.toMatchObject({ statusCode: 404 });
    });

    it('renews, suspends, reactivates and cancels; cancelled is final (404), a date before the start is refused (409), a new subscription can then be assigned', async () => {
      const a = actorOf(SUPER_ID);
      const renewed = await repo.updateSubscription(a, 'uuidtest_org_b', { endDate: utcDay(60), renewalDate: utcDay(55), reason: 'IT renewal' }, META);
      expect(renewed).toMatchObject({ status: 'active', endDate: utcDay(60), renewalDate: utcDay(55), startDate: utcDay(-5) });
      await expect(repo.updateSubscription(a, 'uuidtest_org_b', { renewalDate: utcDay(-100), reason: 'before start' }, META)).rejects.toMatchObject({ statusCode: 409 });
      expect((await repo.updateSubscription(a, 'uuidtest_org_b', { status: 'suspended', reason: 'IT suspend' }, META)).status).toBe('suspended');
      expect((await repo.updateSubscription(a, 'uuidtest_org_b', { status: 'active', reason: 'IT reactivate' }, META)).status).toBe('active');
      expect((await repo.updateSubscription(a, 'uuidtest_org_b', { status: 'cancelled', reason: 'IT cancel' }, META)).status).toBe('cancelled');
      await expect(repo.updateSubscription(a, 'uuidtest_org_b', { status: 'active', reason: 'revive' }, META)).rejects.toMatchObject({ statusCode: 404 });
      const plan = (await repo.listPlans(a)).find((x) => x.planCode === 'IT-FIXTURE');
      await expect(repo.assignSubscription(a, 'uuidtest_org_b', { planId: plan?.planId ?? '', startDate: utcDay(0), status: 'trial' }, META)).resolves.toMatchObject({ organizationId: 'uuidtest_org_b' });
      const logs = await repo.listAuditLogs(a, { page: 1, pageSize: 20, organizationId: 'uuidtest_org_b', action: 'platform.subscription' });
      expect(logs.items.map((i) => i.action)).toEqual(expect.arrayContaining(['platform.subscription.assigned', 'platform.subscription.updated']));
    });

    it('the tenant access query: temporary password flag, latest subscription, and "end date today is still valid, yesterday is not" (UTC)', async () => {
      const sqlText = (await import('../../src/middleware/authentication.middleware.js')).ACCOUNT_STATE_SQL;
      const stateOf = async (organizationId: string, userId: string) => (await connection.withTenantTransaction(tenantOf(organizationId, userId), async (c) =>
        (await c.query<Record<string, unknown>>(sqlText, [userId, organizationId])).rows[0]));
      expect(await stateOf('uuidtest_org_a', COMPANY_ADMIN_ID)).toMatchObject({ must_change_password: false, subscription_status: 'active', subscription_past_end: false });
      const orgId = created?.organizationId ?? ''; const adminId = created?.admin.userId ?? '';
      expect(await stateOf(orgId, adminId)).toMatchObject({ must_change_password: false, subscription_status: null, subscription_past_end: false });
      const plan = (await repo.listPlans(actorOf(SUPER_ID))).find((x) => x.planCode === 'IT-FIXTURE');
      await repo.assignSubscription(actorOf(SUPER_ID), orgId, { planId: plan?.planId ?? '', startDate: utcDay(-3), endDate: utcDay(0), status: 'active' }, META);
      expect(await stateOf(orgId, adminId)).toMatchObject({ subscription_status: 'active', subscription_past_end: false });
      await repo.updateSubscription(actorOf(SUPER_ID), orgId, { endDate: utcDay(-1), reason: 'IT expire' }, META);
      expect(await stateOf(orgId, adminId)).toMatchObject({ subscription_status: 'active', subscription_past_end: true });
      await repo.updateSubscription(actorOf(SUPER_ID), orgId, { endDate: utcDay(1), reason: 'IT renew' }, META);
      expect(await stateOf(orgId, adminId)).toMatchObject({ subscription_past_end: false });
    });
  });
});
