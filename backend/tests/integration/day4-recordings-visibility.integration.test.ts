/**
 * Day 4 (Y7): real PostgreSQL + real RustFS verification of role-based recording history (C13),
 * detail and playback (C14) with audit logging, and the dashboard statistics (C15), on the SCRATCH
 * database (ai_call_m1_scratch), in Rizz Tech (h2h001). Authorization is checked at the API level,
 * with tokens for every role, not through the browser.
 *
 * THIS TEST WRITES TO THE DATABASE AND TO OBJECT STORAGE. Run it only with the owner's separate
 * approval (Day 4 gate G3), after the Day 4 data approval (gate G2).
 *
 * Safety:
 * - Runs ONLY when switched on with AICIP_DAY4_VISIBILITY_TESTS=h2h001. A normal `npm test` skips
 *   this whole file and opens no connection.
 * - Refuses to run (before any connection) unless the configuration is exactly the scratch setup:
 *   DB_NAME ai_call_m1_scratch, a local DB_HOST, DB_PORT 5432, DB_APP_USER m1s_app, NODE_ENV not
 *   production, a LOCAL storage endpoint and the bucket call-recordings. P1 confirms the database and
 *   the login on the server, and P5 reaches the bucket (read-only HeadBucket) before any write.
 * - SINGLE USE: stops before any write if a D4V employee exists, or if the D3V lookup rows are not
 *   the expected ones.
 * - Every step stops the run if an earlier step failed, so no write follows an unexpected result.
 * - Writes ONLY in h2h001 and ONLY through the real API: five D4V logins with random passwords that
 *   are created in memory and never printed (managers D4V-MGR-A and D4V-MGR-B; employees D4V-EMP-A1
 *   and D4V-EMP-A2 reporting to A, D4V-EMP-B1 reporting to B), and three synthetic WAV uploads, one
 *   per employee. Playback requests add audit events. Nothing is deleted and no existing record is
 *   changed (the app has no delete).
 * - The Rizz Tech COMPANY_ADMIN (user 23) is never changed: requests are signed with a token from
 *   the backend's own token service. The Y4 organization is used READ-ONLY (its admin token only
 *   reads or asks for Rizz Tech ids, which must answer 404).
 * - No password, token or playback link may appear in any log entry. The configuration comes from
 *   backend/.env, loaded by `node --env-file=.env`; nothing from it is printed.
 */
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { syntheticWav } from '../helpers/synthetic-audio.js';
import { storageDiagnosticOf } from '../../src/storage/s3.service.js';

const ENABLED = process.env.AICIP_DAY4_VISIBILITY_TESTS === 'h2h001';

const RIZZ_ORG = 'h2h001';
const RIZZ_ADMIN_USER_ID = '23';
const Y4_ORG_A = 'y4_test_org_a';
const BUCKET = 'call-recordings';
const CALL_DATE = '2026-11-24';
const MISSING_ID = '999999999';

const PEOPLE = {
  mgrA: { fullName: 'D4V Test Manager A', email: 'd4v.manager.a@example.test', employeeCode: 'D4V-MGR-A', roleCode: 'MANAGER' },
  mgrB: { fullName: 'D4V Test Manager B', email: 'd4v.manager.b@example.test', employeeCode: 'D4V-MGR-B', roleCode: 'MANAGER' },
  empA1: { fullName: 'D4V Test Employee A1', email: 'd4v.employee.a1@example.test', employeeCode: 'D4V-EMP-A1', roleCode: 'EMPLOYEE' },
  empA2: { fullName: 'D4V Test Employee A2', email: 'd4v.employee.a2@example.test', employeeCode: 'D4V-EMP-A2', roleCode: 'EMPLOYEE' },
  empB1: { fullName: 'D4V Test Employee B1', email: 'd4v.employee.b1@example.test', employeeCode: 'D4V-EMP-B1', roleCode: 'EMPLOYEE' },
} as const;
type PersonKey = keyof typeof PEOPLE;
const PERSON_KEYS = Object.keys(PEOPLE) as PersonKey[];

const randomPassword = (): string => randomBytes(18).toString('base64url');
const PASSWORDS: Record<PersonKey, string> = { mgrA: randomPassword(), mgrB: randomPassword(), empA1: randomPassword(), empA2: randomPassword(), empB1: randomPassword() };

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const PLAYBACK_ACTION = 'recording.playback_url_issued';

type AppModule = typeof import('../../src/app.js');
type ConnectionModule = typeof import('../../src/database/connection.js');
type TokenModule = typeof import('../../src/modules/auth/token.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');
type StorageConfigModule = typeof import('../../src/config/storage.js');
let appModule: AppModule;
let connection: ConnectionModule | undefined;
let tokens: TokenModule;
let loggerModule: LoggerModule;
let storageConfig: StorageConfigModule;

const secrets: string[] = [...Object.values(PASSWORDS)];
let adminToken = '';
const tokenOf = {} as Record<PersonKey, string>;
const employeeIdOf = {} as Record<PersonKey, string>;
const userIdOf = {} as Record<PersonKey, string>;
const recordingOf = {} as Record<'empA1' | 'empA2' | 'empB1', string>;
const ids = { categoryA: '', productA: '', failedRecording: '', y4AdminUserId: '' };
let y4Token = '';
let halted = false;

class SafeTestFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeTestFailure';
  }
}

function safeErrorKind(error: unknown): string {
  if (error instanceof TypeError) return 'TypeError';
  if (error instanceof RangeError) return 'RangeError';
  if (error instanceof SyntaxError) return 'SyntaxError';
  return error instanceof Error ? 'Error' : 'UnknownError';
}

function safeFailure(stepName: string, error: unknown): SafeTestFailure {
  if (error instanceof SafeTestFailure) return error;
  return new SafeTestFailure(`Day 4 ${stepName} failed (${safeErrorKind(error)}); sensitive details withheld.`);
}

function restoreMocksSafely(): void {
  try {
    vi.restoreAllMocks();
  } catch {
    throw new SafeTestFailure('Logger spy cleanup failed; details withheld.');
  }
}

function step(name: string, body: () => Promise<void>, timeout = 30_000): void {
  it(name, { timeout }, async () => {
    if (halted) {
      throw new Error('Not run: an earlier step failed, so the run was stopped.');
    }
    try {
      await body();
    } catch (error: unknown) {
      halted = true;
      throw safeFailure(name, error);
    }
  });
}

function assertNoSensitiveMarker(value: unknown, pattern: RegExp, diagnostic: string): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new SafeTestFailure(`${diagnostic}: content could not be inspected; value withheld.`);
  }
  if (serialized === undefined) {
    throw new SafeTestFailure(`${diagnostic}: content could not be inspected; value withheld.`);
  }
  expect(pattern.test(serialized), `${diagnostic}: sensitive content detected; value withheld.`).toBe(false);
}

function parsePlaybackUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

async function fetchPlaybackUrl(url: string, init: RequestInit | undefined, stage: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new SafeTestFailure(`${stage}: playback request failed; signed URL withheld.`);
  }
}

async function readPlaybackBody(response: Response, stage: string): Promise<ArrayBuffer> {
  try {
    return await response.arrayBuffer();
  } catch {
    throw new SafeTestFailure(`${stage}: playback response could not be read; signed URL withheld.`);
  }
}

function storageEndpoint(): URL {
  return new URL(process.env.S3_ENDPOINT ?? '');
}

function assertScratchTarget(): void {
  const host = (process.env.DB_HOST ?? '').trim() || 'localhost';
  const port = (process.env.DB_PORT ?? '').trim() || '5432';
  const problems: string[] = [];
  if (process.env.DB_NAME !== 'ai_call_m1_scratch') problems.push('DB_NAME must be ai_call_m1_scratch');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) problems.push('DB_HOST must be local');
  if (port !== '5432') problems.push('DB_PORT must be 5432');
  if (process.env.DB_APP_USER !== 'm1s_app') problems.push('DB_APP_USER must be m1s_app');
  if (process.env.NODE_ENV === 'production') problems.push('NODE_ENV must not be production');
  let endpointHost = '';
  try {
    endpointHost = storageEndpoint().hostname;
  } catch {
    endpointHost = '';
  }
  if (!['127.0.0.1', 'localhost'].includes(endpointHost)) problems.push('S3_ENDPOINT must be the local RustFS');
  if (process.env.S3_BUCKET !== BUCKET) problems.push(`S3_BUCKET must be ${BUCKET}`);
  if (problems.length > 0) {
    throw new Error(`Refusing to run the Day 4 visibility test: ${problems.join('; ')}.`);
  }
}

const app = () => appModule.createApp();
const bearer = (token: string) => `Bearer ${token}`;
const get = (path: string, token: string) => request(app()).get(path).set('Authorization', bearer(token));
const post = (path: string, token: string) => request(app()).post(path).set('Authorization', bearer(token));

async function tokenFor(userId: string, organizationId: string, roleCode: string): Promise<string> {
  const issued = await tokens.createTenantAccessToken({ userId, organizationId, roleCode });
  secrets.push(issued.token);
  return issued.token;
}

async function readRows(organizationId: string, sql: string, values: readonly unknown[] = []) {
  return connection!.withTenantTransaction({ organizationId, userId: RIZZ_ADMIN_USER_ID }, async (client) => {
    const result = await client.query(sql, values);
    return result.rows;
  });
}

function upload(token: string, file: Buffer, filename: string) {
  return request(app())
    .post('/api/recordings')
    .set('Authorization', bearer(token))
    .field('recordingDate', CALL_DATE)
    .field('categoryId', ids.categoryA)
    .field('productServiceId', ids.productA)
    .field('customerReference', 'D4V-CUSTOMER-REF')
    .field('consentAccepted', 'true')
    .attach('audioFile', file, filename);
}

const idsIn = (body: { recordings: { recordingId: string }[] }): string[] => body.recordings.map((row) => row.recordingId).sort();
const strip = (body: { error: { code: string; message: string } }) => ({ code: body.error.code, message: body.error.message });
const auditCount = async (userId?: string): Promise<number> => {
  const rows = userId === undefined
    ? await readRows(RIZZ_ORG, 'SELECT count(*)::int AS n FROM public.audit_logs WHERE organization_id = $1 AND action = $2', [RIZZ_ORG, PLAYBACK_ACTION])
    : await readRows(RIZZ_ORG, 'SELECT count(*)::int AS n FROM public.audit_logs WHERE organization_id = $1 AND action = $2 AND user_id = $3::bigint', [RIZZ_ORG, PLAYBACK_ACTION, userId]);
  return Number(rows[0]?.['n']);
};

const COUNTS_SQL =
  'SELECT count(*)::int AS total, count(*) FILTER (WHERE upload_status = $2)::int AS uploaded, ' +
  "count(*) FILTER (WHERE upload_status = 'failed')::int AS failed FROM public.call_recordings " +
  'WHERE organization_id = $1 AND deleted_at IS NULL';

describe.skipIf(!ENABLED)('Day 4 Y7: role-based history, detail, playback, audit and dashboard (h2h001, single use)', () => {
  beforeAll(async () => {
    assertScratchTarget();
    try {
      vi.stubEnv('DB_POOL_MAX', '1');
      loggerModule = await import('../../src/common/logger.js');
      connection = await import('../../src/database/connection.js');
      tokens = await import('../../src/modules/auth/token.service.js');
      storageConfig = await import('../../src/config/storage.js');
      appModule = await import('../../src/app.js');
    } catch (error: unknown) {
      throw safeFailure('setup', error);
    }
  });

  afterAll(async () => {
    try {
      await connection?.closeDatabasePools();
    } catch (error: unknown) {
      throw safeFailure('database pool close', error);
    } finally {
      try {
        vi.unstubAllEnvs();
      } catch {
        throw new SafeTestFailure('Environment cleanup failed; details withheld.');
      }
    }
  });

  beforeEach(() => {
    try {
      for (const method of LOG_METHODS) {
        vi.spyOn(loggerModule.logger, method).mockImplementation(() => undefined);
      }
    } catch (error: unknown) {
      throw safeFailure('logger spy setup', error);
    }
  });

  afterEach(() => {
    let loggedKnownSecret: boolean;
    try {
      const logged = JSON.stringify(LOG_METHODS.flatMap((method) => vi.mocked(loggerModule.logger[method]).mock.calls));
      if (logged === undefined) {
        throw new SafeTestFailure('Logger safety check could not inspect captured content; value withheld.');
      }
      loggedKnownSecret = secrets.some((secret) => logged.includes(secret));
    } catch {
      restoreMocksSafely();
      throw new SafeTestFailure('Logger safety check failed; captured content withheld.');
    }
    restoreMocksSafely();
    expect(loggedKnownSecret, 'A known secret was captured by the logger; log content withheld.').toBe(false);
  });

  // ------------------------------------------------------------------ P: preflight (read-only)

  step('P1 the database is ai_call_m1_scratch and the login is m1s_app', async () => {
    const rows = await readRows(RIZZ_ORG, 'SELECT pg_catalog.current_database() AS db, session_user AS login');
    expect(rows).toEqual([{ db: 'ai_call_m1_scratch', login: 'm1s_app' }]);
  });

  step('P2 the token for user 23 is the active Rizz Tech COMPANY_ADMIN', async () => {
    adminToken = await tokenFor(RIZZ_ADMIN_USER_ID, RIZZ_ORG, 'COMPANY_ADMIN');
    const res = await get('/api/auth/me', adminToken);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ userId: RIZZ_ADMIN_USER_ID, organizationId: RIZZ_ORG, roleCode: 'COMPANY_ADMIN' });
  });

  step('P3 only the approved G2 manager exists; G3 identifiers are unused; D3V prerequisites exist', async () => {
    const g3Identifiers = PERSON_KEYS.flatMap((key) => [
      PEOPLE[key].employeeCode.toLowerCase(),
      PEOPLE[key].email.toLowerCase(),
    ]);
    const employeeCodeRows = await readRows(
      RIZZ_ORG,
      'SELECT lower(employee_code) AS identifier FROM public.employees WHERE organization_id = $1 AND lower(employee_code) = ANY($2::text[])',
      [RIZZ_ORG, g3Identifiers],
    );
    const employeeCodeCollisions = new Set(employeeCodeRows.map((row) => String(row['identifier'])));
    const employeeCodeCollisionFixtures = PERSON_KEYS
      .filter((key) => {
        const fixture = PEOPLE[key];
        return employeeCodeCollisions.has(fixture.employeeCode.toLowerCase()) || employeeCodeCollisions.has(fixture.email.toLowerCase());
      })
      .map((key) => PEOPLE[key].employeeCode);
    if (employeeCodeCollisionFixtures.length > 0) {
      throw new SafeTestFailure(`P3 blocked: employee_code collision for G3 fixture(s): ${employeeCodeCollisionFixtures.join(', ')}. No records were changed.`);
    }

    const userEmailRows = await readRows(
      RIZZ_ORG,
      'SELECT lower(email) AS identifier FROM public.users WHERE organization_id = $1 AND lower(email) = ANY($2::text[])',
      [RIZZ_ORG, g3Identifiers],
    );
    const userEmailCollisions = new Set(userEmailRows.map((row) => String(row['identifier'])));
    const userEmailCollisionFixtures = PERSON_KEYS
      .filter((key) => {
        const fixture = PEOPLE[key];
        return userEmailCollisions.has(fixture.email.toLowerCase()) || userEmailCollisions.has(fixture.employeeCode.toLowerCase());
      })
      .map((key) => PEOPLE[key].employeeCode);
    if (userEmailCollisionFixtures.length > 0) {
      throw new SafeTestFailure(`P3 blocked: users.email collision for G3 fixture(s): ${userEmailCollisionFixtures.join(', ')}. Email values are redacted; no records were changed.`);
    }

    const d4vEmployees = await readRows(
      RIZZ_ORG,
      'SELECT e.employee_code, e.full_name, lower(u.email) AS email, r.role_code, e.employment_status, u.status AS account_status ' +
        'FROM public.employees e LEFT JOIN public.users u ON u.user_id = e.user_id AND u.organization_id = e.organization_id ' +
        'LEFT JOIN public.roles r ON r.role_id = u.role_id ' +
        'WHERE e.organization_id = $1 AND lower(e.employee_code) LIKE $2 ORDER BY lower(e.employee_code)',
      [RIZZ_ORG, 'd4v%'],
    );
    const observedD4vCodes = d4vEmployees.map((row) => String(row['employee_code']));
    const unexpectedD4vCodes = observedD4vCodes.filter((code) => code !== 'D4V-MGR-BROWSER');
    if (unexpectedD4vCodes.length > 0) {
      throw new SafeTestFailure('P3 blocked: unexpected D4V employee code(s) detected; identifiers withheld. Only D4V-MGR-BROWSER is approved; no records were changed.');
    }
    const [g2Manager] = d4vEmployees;
    if (d4vEmployees.length !== 1 || g2Manager === undefined) {
      throw new SafeTestFailure(`P3 blocked: expected exactly one D4V-MGR-BROWSER employee; found ${d4vEmployees.length} D4V employee record(s). No records were changed.`);
    }
    const mismatchedManagerFields: string[] = [];
    if (g2Manager['employee_code'] !== 'D4V-MGR-BROWSER') mismatchedManagerFields.push('employee_code');
    if (g2Manager['full_name'] !== 'D4V Browser Manager') mismatchedManagerFields.push('name');
    if (g2Manager['email'] !== 'd4v.browser.manager@example.test') mismatchedManagerFields.push('email');
    if (g2Manager['role_code'] !== 'MANAGER') mismatchedManagerFields.push('role_code');
    if (g2Manager['employment_status'] !== 'active') mismatchedManagerFields.push('employment_status');
    if (g2Manager['account_status'] !== 'active') mismatchedManagerFields.push('account_status');
    if (mismatchedManagerFields.length > 0) {
      throw new SafeTestFailure(`P3 blocked: D4V-MGR-BROWSER failed G2 manager verification (${mismatchedManagerFields.join(', ')}). No account values were logged and no records were changed.`);
    }

    const directReport = await readRows(
      RIZZ_ORG,
      'SELECT e.employee_code, m.employee_code AS manager_employee_code ' +
        'FROM public.employees e LEFT JOIN public.employees m ON m.employee_id = e.manager_employee_id ' +
        'AND m.organization_id = e.organization_id WHERE e.organization_id = $1 AND lower(e.employee_code) = lower($2::text)',
      [RIZZ_ORG, 'D3V-EMP-02'],
    );
    if (
      directReport.length !== 1 ||
      directReport[0]?.['employee_code'] !== 'D3V-EMP-02' ||
      directReport[0]?.['manager_employee_code'] !== 'D4V-MGR-BROWSER'
    ) {
      throw new SafeTestFailure('P3 blocked: D3V-EMP-02 is not assigned to D4V-MGR-BROWSER in Rizz Tech. No records were changed.');
    }

    const categories = await readRows(RIZZ_ORG, "SELECT category_id FROM public.call_categories WHERE organization_id = $1 AND category_name = 'D3V Test Category A' AND status = 'active'", [RIZZ_ORG]);
    const products = await readRows(RIZZ_ORG, "SELECT product_service_id FROM public.product_services WHERE organization_id = $1 AND product_service_name = 'D3V Test Product A' AND status = 'active'", [RIZZ_ORG]);
    expect(categories).toHaveLength(1);
    expect(products).toHaveLength(1);
    ids.categoryA = String(categories[0]?.['category_id']);
    ids.productA = String(products[0]?.['product_service_id']);
    const failed = await readRows(RIZZ_ORG, "SELECT recording_id FROM public.call_recordings WHERE organization_id = $1 AND upload_status = 'failed' AND original_filename = 'd3v-cleanup-check.wav'", [RIZZ_ORG]);
    expect(failed).toHaveLength(1);
    ids.failedRecording = String(failed[0]?.['recording_id']);
  });

  step('P4 the Y4 organization exists, has an active COMPANY_ADMIN and no recordings (read-only)', async () => {
    const admins = await readRows(
      Y4_ORG_A,
      "SELECT u.user_id FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = 'COMPANY_ADMIN' AND u.status = 'active' ORDER BY u.user_id LIMIT 1",
    );
    expect(admins).toHaveLength(1);
    ids.y4AdminUserId = String(admins[0]?.['user_id']);
    expect(await readRows(Y4_ORG_A, 'SELECT count(*)::int AS n FROM public.call_recordings')).toEqual([{ n: 0 }]);
  });

  step('P5 storage: the configured keys reach the private bucket (read-only HeadBucket)', async () => {
    let status: number | undefined;
    try {
      const result = await storageConfig.getStorageClient().send(new HeadBucketCommand({ Bucket: BUCKET }));
      status = result.$metadata.httpStatusCode;
    } catch (error: unknown) {
      const diagnostic = storageDiagnosticOf(error);
      const safeStatus = diagnostic.httpStatus ?? 'unknown';
      const safeCode = diagnostic.sdkErrorName ?? diagnostic.systemCode ?? 'unknown';
      throw new SafeTestFailure(`P5 HeadBucket failed (status=${safeStatus}, code=${safeCode}; details withheld).`);
    }
    expect(status).toBe(200);
  });

  // ------------------------------------------------------------------ W: test people (database writes)

  step('W1 the admin creates managers D4V-MGR-A and D4V-MGR-B through the API (201)', async () => {
    for (const key of ['mgrA', 'mgrB'] as const) {
      const res = await post('/api/employees', adminToken).send({ ...PEOPLE[key], password: PASSWORDS[key] });
      expect(res.status).toBe(201);
      expect(res.body.employee).toMatchObject({ employeeCode: PEOPLE[key].employeeCode, roleCode: 'MANAGER', accountStatus: 'active' });
      employeeIdOf[key] = res.body.employee.employeeId;
    }
  });

  step('W2 the admin creates employees A1 and A2 (manager A) and B1 (manager B) (201)', async () => {
    const plan: [PersonKey, PersonKey][] = [['empA1', 'mgrA'], ['empA2', 'mgrA'], ['empB1', 'mgrB']];
    for (const [key, manager] of plan) {
      const res = await post('/api/employees', adminToken).send({ ...PEOPLE[key], password: PASSWORDS[key], managerEmployeeId: employeeIdOf[manager] });
      expect(res.status).toBe(201);
      expect(res.body.employee).toMatchObject({ employeeCode: PEOPLE[key].employeeCode, roleCode: 'EMPLOYEE', manager: { employeeId: employeeIdOf[manager] } });
      employeeIdOf[key] = res.body.employee.employeeId;
    }
  });

  step('W3 tokens for the five D4V users (role re-read from the database on every request)', async () => {
    for (const key of PERSON_KEYS) {
      const rows = await readRows(RIZZ_ORG, 'SELECT user_id FROM public.employees WHERE employee_id = $1::uuid', [employeeIdOf[key]]);
      userIdOf[key] = String(rows[0]?.['user_id']);
      tokenOf[key] = await tokenFor(userIdOf[key], RIZZ_ORG, PEOPLE[key].roleCode);
    }
    expect((await get('/api/auth/me', tokenOf.mgrA)).body.user).toMatchObject({ roleCode: 'MANAGER' });
    expect((await get('/api/auth/me', tokenOf.empA1)).body.user).toMatchObject({ roleCode: 'EMPLOYEE' });
  });

  step('W4 each employee uploads one synthetic WAV (201)', async () => {
    const plan: ['empA1' | 'empA2' | 'empB1', number][] = [['empA1', 330], ['empA2', 392], ['empB1', 494]];
    for (const [key, frequency] of plan) {
      const res = await upload(tokenOf[key], syntheticWav({ seconds: 1, frequency }), `d4v-${key}.wav`);
      expect(res.status).toBe(201);
      expect(res.body.recording).toMatchObject({ uploadStatus: 'uploaded' });
      recordingOf[key] = res.body.recording.recordingId;
    }
  }, 90_000);

  // ------------------------------------------------------------------ V: visibility

  step('V1 employee A1 sees only their own recording', async () => {
    const res = await get('/api/recordings', tokenOf.empA1);
    expect(res.status).toBe(200);
    expect(idsIn(res.body)).toEqual([recordingOf.empA1]);
    expect(res.body.total).toBe(1);
    assertNoSensitiveMarker(res.body, /tenants\/|storage_|bucket/i, 'V1 recording list');
  });

  step('V2 employee A1 cannot see, open or play a colleague\'s or another team\'s recording: the same 404 as a missing one', async () => {
    const missing = await get(`/api/recordings/${MISSING_ID}`, tokenOf.empA1);
    expect(missing.status).toBe(404);
    for (const other of [recordingOf.empA2, recordingOf.empB1]) {
      const detail = await get(`/api/recordings/${other}`, tokenOf.empA1);
      const play = await post(`/api/recordings/${other}/playback-url`, tokenOf.empA1);
      expect(detail.status).toBe(404);
      expect(play.status).toBe(404);
      expect(strip(detail.body)).toEqual(strip(missing.body));
      assertNoSensitiveMarker(play.body, /X-Amz|http/i, 'V2 denied playback response');
    }
  });

  step('V3 a filter cannot widen an employee\'s view', async () => {
    const res = await get(`/api/recordings?employeeId=${employeeIdOf.empB1}`, tokenOf.empA1);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    const fromAnother = await get(`/api/recordings?employeeId=${employeeIdOf.empA2}`, tokenOf.empA1);
    expect(fromAnother.body.total).toBe(0);
  });

  step('V4 manager A sees exactly the recordings of employees A1 and A2', async () => {
    const res = await get('/api/recordings', tokenOf.mgrA);
    expect(res.status).toBe(200);
    expect(idsIn(res.body)).toEqual([recordingOf.empA1, recordingOf.empA2].sort());
    expect(res.body.total).toBe(2);
  });

  step('V5 manager A cannot see, open or play team B\'s recording (404), and the employeeId filter cannot widen the view', async () => {
    const missing = await get(`/api/recordings/${MISSING_ID}`, tokenOf.mgrA);
    const detail = await get(`/api/recordings/${recordingOf.empB1}`, tokenOf.mgrA);
    const play = await post(`/api/recordings/${recordingOf.empB1}/playback-url`, tokenOf.mgrA);
    expect([detail.status, play.status]).toEqual([404, 404]);
    expect(strip(detail.body)).toEqual(strip(missing.body));
    const filtered = await get(`/api/recordings?employeeId=${employeeIdOf.empB1}`, tokenOf.mgrA);
    expect(filtered.body.total).toBe(0);
    // A manager does not see their own (empty) uploads, nor the D3V recordings of people outside the team.
    const own = await get('/api/recordings', tokenOf.mgrB);
    expect(idsIn(own.body)).toEqual([recordingOf.empB1]);
  });

  step('V6 the company admin sees every recording of the organization, matching the database', async () => {
    const db = (await readRows(RIZZ_ORG, COUNTS_SQL, [RIZZ_ORG, 'uploaded']))[0] ?? {};
    const res = await get('/api/recordings?pageSize=100', adminToken);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(db['total']);
    expect(res.body.recordings).toHaveLength(Number(db['total']));
    for (const id of Object.values(recordingOf)) {
      expect(idsIn(res.body)).toContain(id);
    }
    const detail = await get(`/api/recordings/${recordingOf.empB1}`, adminToken);
    expect(detail.status).toBe(200);
    expect(detail.body.recording).toMatchObject({ recordingId: recordingOf.empB1, canPlay: true, analysisStatus: 'pending' });
  });

  step('V7 pagination, filters and sorting work and stay inside the role\'s view', async () => {
    const page1 = await get('/api/recordings?pageSize=2&page=1', adminToken);
    const page2 = await get('/api/recordings?pageSize=2&page=2', adminToken);
    expect(page1.body.recordings).toHaveLength(2);
    expect(idsIn(page1.body).some((id) => idsIn(page2.body).includes(id))).toBe(false);
    const failedOnly = await get('/api/recordings?uploadStatus=failed', adminToken);
    expect(idsIn(failedOnly.body)).toEqual([ids.failedRecording]);
    const byDate = await get(`/api/recordings?from=${CALL_DATE}&to=${CALL_DATE}&employeeId=${employeeIdOf.empA2}`, tokenOf.mgrA);
    expect(idsIn(byDate.body)).toEqual([recordingOf.empA2]);
  });

  // ------------------------------------------------------------------ Y: playback and audit

  step('Y1 employee A1 plays their own recording: a real signed link works, and exactly one audit event is written', async () => {
    const before = await auditCount(userIdOf.empA1);
    const res = await post(`/api/recordings/${recordingOf.empA1}/playback-url`, tokenOf.empA1);
    expect(res.status).toBe(200);
    const playback = res.body?.playback;
    const urlValue: unknown = playback?.url;
    if (typeof urlValue === 'string') secrets.push(urlValue);
    if (typeof urlValue !== 'string' || urlValue.length === 0) {
      throw new SafeTestFailure('Y1: playback URL was not issued; value withheld.');
    }
    expect({
      expiresInSeconds: playback?.expiresInSeconds,
      contentType: playback?.contentType,
    }).toEqual({ expiresInSeconds: 300, contentType: 'audio/wav' });
    const parsedUrl = parsePlaybackUrl(urlValue);
    if (parsedUrl === null) {
      throw new SafeTestFailure('Y1: playback URL was not parseable; value withheld.');
    }
    expect(parsedUrl.searchParams.get('X-Amz-Expires')).toBe('300');
    const audio = await fetchPlaybackUrl(urlValue, undefined, 'Y1');
    expect(audio.status).toBe(200);
    expect((await readPlaybackBody(audio, 'Y1')).byteLength).toBe(16044);
    const ranged = await fetchPlaybackUrl(urlValue, { headers: { Range: 'bytes=0-99' } }, 'Y1 range');
    expect([200, 206]).toContain(ranged.status);
    expect(await auditCount(userIdOf.empA1)).toBe(before + 1);
    const rows = await readRows(RIZZ_ORG, 'SELECT actor_type, entity_type, entity_id, details FROM public.audit_logs WHERE action = $1 AND user_id = $2::bigint ORDER BY audit_log_id DESC LIMIT 1', [PLAYBACK_ACTION, userIdOf.empA1]);
    const auditRow = rows[0];
    const auditDetails = auditRow?.['details'];
    const detailsRecord = typeof auditDetails === 'object' && auditDetails !== null && !Array.isArray(auditDetails)
      ? auditDetails as Record<string, unknown>
      : {};
    expect({
      actor_type: auditRow?.['actor_type'],
      entity_type: auditRow?.['entity_type'],
      entity_id: auditRow?.['entity_id'],
      role: detailsRecord['role'],
      expiresInSeconds: detailsRecord['expiresInSeconds'],
    }).toEqual({
      actor_type: 'user',
      entity_type: 'call_recording',
      entity_id: recordingOf.empA1,
      role: 'EMPLOYEE',
      expiresInSeconds: 300,
    });
    assertNoSensitiveMarker(auditRow, /X-Amz|tenants\//i, 'Y1 playback audit row');
  });

  step('Y2 manager A and the admin can play team recordings; each issue adds exactly one audit event', async () => {
    const before = await auditCount();
    const manager = await post(`/api/recordings/${recordingOf.empA2}/playback-url`, tokenOf.mgrA);
    const admin = await post(`/api/recordings/${recordingOf.empB1}/playback-url`, adminToken);
    const playbackUrls: unknown[] = [manager.body?.playback?.url, admin.body?.playback?.url];
    for (const url of playbackUrls) {
      if (typeof url === 'string') secrets.push(url);
    }
    expect(playbackUrls.every((url) => typeof url === 'string' && url.length > 0), 'Y2 playback URL issuance was incomplete; values withheld.').toBe(true);
    expect([manager.status, admin.status]).toEqual([200, 200]);
    expect(await auditCount()).toBe(before + 2);
  });

  step('Y3 denied or impossible playback writes no audit event and returns no link', async () => {
    const before = await auditCount();
    const denied = await post(`/api/recordings/${recordingOf.empB1}/playback-url`, tokenOf.empA1);
    const failedAsAdmin = await post(`/api/recordings/${ids.failedRecording}/playback-url`, adminToken);
    const missing = await post(`/api/recordings/${MISSING_ID}/playback-url`, adminToken);
    expect([denied.status, failedAsAdmin.status, missing.status]).toEqual([404, 409, 404]);
    for (const res of [denied, failedAsAdmin, missing]) {
      assertNoSensitiveMarker(res.body, /X-Amz|http/i, 'Y3 denied playback response');
    }
    expect(await auditCount()).toBe(before);
  });

  // ------------------------------------------------------------------ X: other organization

  step('X1 a Y4 company admin cannot see, open or play any Rizz Tech recording (404 as for a missing one)', async () => {
    y4Token = await tokenFor(ids.y4AdminUserId, Y4_ORG_A, 'COMPANY_ADMIN');
    const list = await get('/api/recordings', y4Token);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(0);
    const filtered = await get(`/api/recordings?employeeId=${employeeIdOf.empA1}&categoryId=${ids.categoryA}`, y4Token);
    expect(filtered.body.total).toBe(0);
    const missing = await get(`/api/recordings/${MISSING_ID}`, y4Token);
    for (const id of Object.values(recordingOf)) {
      const detail = await get(`/api/recordings/${id}`, y4Token);
      const play = await post(`/api/recordings/${id}/playback-url`, y4Token);
      expect([detail.status, play.status]).toEqual([404, 404]);
      expect(strip(detail.body)).toEqual(strip(missing.body));
    }
    const dashboard = await get('/api/dashboard/stats', y4Token);
    expect(dashboard.body.stats.totals).toEqual({ recordings: 0, uploaded: 0, failed: 0, uploading: 0 });
  });

  step('X2 a client-chosen organization or invalid parameters can never widen access (400)', async () => {
    for (const path of [
      '/api/recordings?organizationId=h2h001',
      '/api/recordings?page=0',
      '/api/recordings?pageSize=101',
      '/api/recordings?from=2026-11-20&to=2026-11-10',
      '/api/recordings?employeeId=1.5',
      '/api/recordings?page=1&page=2',
      '/api/recordings/abc',
      '/api/dashboard/stats?organizationId=h2h001',
    ]) {
      const res = await get(path, y4Token);
      expect(res.status, path).toBe(400);
    }
    const res = await post('/api/recordings/abc/playback-url', tokenOf.empA1);
    expect(res.status).toBe(400);
  });

  // ------------------------------------------------------------------ D: dashboard

  step('D1 the admin dashboard matches direct database counts', async () => {
    const db = (await readRows(RIZZ_ORG, COUNTS_SQL, [RIZZ_ORG, 'uploaded']))[0] ?? {};
    const employees = (await readRows(RIZZ_ORG, "SELECT count(*)::int AS total, count(*) FILTER (WHERE employment_status = 'active')::int AS active FROM public.employees WHERE organization_id = $1", [RIZZ_ORG]))[0] ?? {};
    const res = await get('/api/dashboard/stats', adminToken);
    expect(res.status).toBe(200);
    const stats = res.body.stats;
    expect(stats.scope).toBe('organization');
    expect(stats.totals).toMatchObject({ recordings: db['total'], uploaded: db['uploaded'], failed: db['failed'], uploading: 0 });
    expect(stats.employees).toEqual({ total: employees['total'], active: employees['active'] });
    expect(stats.analysis).toEqual({ pending: db['uploaded'], analysed: 0 });
    expect(stats.byCategory.reduce((sum: number, item: { recordings: number }) => sum + item.recordings, 0)).toBe(db['total']);
    expect(stats.byDay).toHaveLength(30);
    const window = (await readRows(RIZZ_ORG, "SELECT count(*)::int AS n FROM public.call_recordings WHERE organization_id = $1 AND deleted_at IS NULL AND recording_date BETWEEN (now() AT TIME ZONE 'Asia/Kolkata')::date - 29 AND (now() AT TIME ZONE 'Asia/Kolkata')::date", [RIZZ_ORG]))[0] ?? {};
    expect(stats.byDay.reduce((sum: number, day: { recordings: number }) => sum + day.recordings, 0)).toBe(window['n']);
    const byEmployee = stats.byEmployee as { employeeId: string; recordings: number }[];
    expect(byEmployee.length).toBeLessThanOrEqual(10);
    expect(byEmployee.find((row) => row.employeeId === employeeIdOf.empA1)?.recordings).toBe(1);
    assertNoSensitiveMarker(stats, /tenants\/|storage_|bucket/i, 'D1 dashboard statistics');
  });

  step('D2 the manager and employee dashboards are limited to their own scope', async () => {
    const manager = await get('/api/dashboard/stats', tokenOf.mgrA);
    expect(manager.body.stats.scope).toBe('team');
    expect(manager.body.stats.totals).toMatchObject({ recordings: 2, uploaded: 2, failed: 0 });
    expect(manager.body.stats.employees).toEqual({ total: 2, active: 2 });
    expect((manager.body.stats.byEmployee as { employeeId: string }[]).map((row) => row.employeeId).sort()).toEqual([employeeIdOf.empA1, employeeIdOf.empA2].sort());
    const employee = await get('/api/dashboard/stats', tokenOf.empA1);
    expect(employee.body.stats.scope).toBe('own');
    expect(employee.body.stats.totals).toMatchObject({ recordings: 1, uploaded: 1, failed: 0 });
    expect(employee.body.stats.employees).toBeNull();
    const empty = await get('/api/dashboard/stats', tokenOf.mgrB);
    expect(empty.body.stats.totals.recordings).toBe(1);
  });

  step('F1 final state: three D4V recordings, all uploaded; three new audit events (Y1 one, Y2 two)', async () => {
    const rows = await readRows(RIZZ_ORG, "SELECT r.upload_status FROM public.call_recordings r JOIN public.employees e ON e.employee_id = r.employee_id WHERE e.employee_code LIKE 'D4V-%'");
    expect(rows.map((row) => row['upload_status'])).toEqual(['uploaded', 'uploaded', 'uploaded']);
    const audit = await readRows(RIZZ_ORG, 'SELECT count(*)::int AS n FROM public.audit_logs WHERE organization_id = $1 AND action = $2 AND entity_id = ANY($3::text[])', [RIZZ_ORG, PLAYBACK_ACTION, Object.values(recordingOf)]);
    expect(audit[0]?.['n']).toBe(3);
  });
});
