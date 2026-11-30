/**
 * Endpoint tests for the Day 4 recording history, employee filter, detail and playback APIs.
 *
 * The real Express app runs, with the real authentication, tenant and role middleware, the real
 * validation and the central error handler. Only the token verification, the database module, the
 * recording store and the link signer are fakes. The fake database answers the authentication
 * re-check with an account of the role under test and the recording queries with fabricated rows;
 * which rows a role may really see is verified against PostgreSQL in the opt-in integration test.
 * No database, RustFS, network or .env access. All identities and values are fabricated.
 */
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyTenantAccessToken: vi.fn(),
  withTenantTransaction: vi.fn(),
  query: vi.fn(),
  prepareLoginService: vi.fn(),
  head: vi.fn(),
  sign: vi.fn(),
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
vi.mock('../../src/storage/s3.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/storage/s3.service.js')>()),
  getRecordingStore: () => ({
    target: { provider: 'rustfs', bucket: 'fake-recordings-bucket' },
    headRecordingObject: mocks.head,
    putRecordingObject: vi.fn(),
    deleteRecordingObject: vi.fn(),
  }),
}));
vi.mock('../../src/storage/signed-url.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/storage/signed-url.service.js')>()),
  getPlaybackUrlSigner: () => ({ createPlaybackUrl: mocks.sign }),
}));

type AppModule = typeof import('../../src/app.js');
type LoggerModule = typeof import('../../src/common/logger.js');
type PlaybackModule = typeof import('../../src/modules/recordings/recording-playback.service.js');
type StorageErrorsModule = typeof import('../../src/storage/storage-errors.js');
let appModule: AppModule;
let loggerModule: LoggerModule;
let playback: PlaybackModule;
let storageErrors: StorageErrorsModule;

const TOKEN = 'fakeheader.fakepayload.fake-signature_d4';
const AUTH_HEADER = `Bearer ${TOKEN}`;
const ORGANIZATION_ID = 'org_fake_d4';
const USER_ID = '4242';
const CLAIMS = {
  userId: USER_ID,
  organizationId: ORGANIZATION_ID,
  roleCode: 'EMPLOYEE',
  tokenId: '6a1f0c2e-4b7d-4e9a-8c3b-1d2e3f4a5b6c',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_900,
};
const KEY = 'tenants/org_fake_d4/recordings/2026/11/0f8fad5b-d9cb-469f-a165-70867728950e.wav';
const SIGNED_URL = 'http://127.0.0.1:9000/fake-recordings-bucket/FAKEOBJECT?X-Amz-Signature=FAKESIGNATURE';
const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

const ROW = {
  recording_id: '101',
  original_filename: 'call.wav',
  recording_date: '2026-11-24',
  customer_reference: null,
  call_outcome: null,
  upload_status: 'uploaded',
  recording_status: 'uploaded',
  file_size_bytes: '32044',
  uploaded_at: new Date('2026-11-25T14:00:05.000Z'),
  created_at: new Date('2026-11-25T14:00:00.000Z'),
  employee_id: '00000000-0000-4000-8000-000000000055',
  employee_code: 'D3V-EMP-02',
  full_name: 'Fake Employee',
  category_name: 'Fake Category',
  product_service_name: 'Fake Product',
};
const DETAIL_ROW = { ...ROW, description: null, consent_version: 'v1', consent_declared_at: new Date('2026-11-25T13:59:00.000Z'), mime_type: 'audio/wav' };

/** What the fake database returns; reset before every test. */
const db: {
  role: string;
  total: string;
  listRows: unknown[];
  employeeOptionRows: unknown[];
  detailRows: unknown[];
  lookupRows: unknown[];
  auditRows: unknown[];
  auditError: unknown;
  listError: unknown;
} = {
  role: 'EMPLOYEE',
  total: '0',
  listRows: [],
  employeeOptionRows: [],
  detailRows: [],
  lookupRows: [],
  auditRows: [],
  auditError: undefined,
  listError: undefined,
};
let events: string[];

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0d4',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-history-test',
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
  playback = await import('../../src/modules/recordings/recording-playback.service.js');
  storageErrors = await import('../../src/storage/storage-errors.js');
  appModule = await import('../../src/app.js');
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  events = [];
  db.role = 'EMPLOYEE';
  db.total = '0';
  db.listRows = [];
  db.employeeOptionRows = [];
  db.detailRows = [];
  db.lookupRows = [{ recording_id: '101', storage_key: KEY, mime_type: 'audio/wav', upload_status: 'uploaded' }];
  db.auditRows = [{ audit_log_id: '9' }];
  db.auditError = undefined;
  db.listError = undefined;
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
    if (sql.startsWith('INSERT INTO public.audit_logs')) {
      events.push('audit');
      if (db.auditError !== undefined) {
        throw db.auditError;
      }
      return { rows: db.auditRows };
    }
    if (sql.startsWith('SELECT e.employee_id, e.employee_code, e.full_name FROM public.call_recordings r')) {
      if (db.listError !== undefined) {
        throw db.listError;
      }
      return { rows: db.employeeOptionRows };
    }
    if (sql.startsWith('SELECT count(*) AS total')) {
      if (db.listError !== undefined) {
        throw db.listError;
      }
      return { rows: [{ total: db.total }] };
    }
    if (sql.includes('r.storage_key')) {
      return { rows: db.lookupRows };
    }
    if (sql.includes('r.description')) {
      return { rows: db.detailRows };
    }
    if (sql.includes('LIMIT $')) {
      return { rows: db.listRows };
    }
    throw new Error('unexpected SQL in test');
  });
  mocks.head.mockImplementation(async () => {
    events.push('head');
    return { sizeBytes: 32044, contentType: 'audio/wav' };
  });
  mocks.sign.mockImplementation(async () => {
    events.push('sign');
    return { url: SIGNED_URL, expiresInSeconds: 300, expiresAt: new Date('2026-11-26T05:05:00.000Z') };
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
const post = (path: string) => request(appModule.app).post(path).set('Authorization', AUTH_HEADER);
const recordingQueries = (): [string, unknown[]][] =>
  mocks.query.mock.calls.filter(([sql]) => !String(sql).includes('AS user_status')) as [string, unknown[]][];
const allLogs = (): string => JSON.stringify(LOG_METHODS.flatMap((method) => vi.mocked(loggerModule.logger[method]).mock.calls));

describe('access control', () => {
  it('401 without a token on history, employee options, detail and playback routes', async () => {
    for (const res of [
      await request(appModule.app).get('/api/recordings'),
      await request(appModule.app).get('/api/recordings/employee-options?search=Fa'),
      await request(appModule.app).get('/api/recordings/101'),
      await request(appModule.app).post('/api/recordings/101/playback-url'),
    ]) {
      expect(res.status).toBe(401);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect(recordingQueries()).toEqual([]);
  });

  it('upload and "mine" stay employee-only: a manager and an admin get 403 and no recording query', async () => {
    for (const role of ['MANAGER', 'COMPANY_ADMIN']) {
      db.role = role;
      expect((await get('/api/recordings/mine')).status).toBe(403);
      expect((await post('/api/recordings').attach('audioFile', Buffer.from('x'), 'a.wav')).status).toBe(403);
    }
    expect(recordingQueries()).toEqual([]);
  });

  it('a client-chosen organization is refused with 400 before any recording query', async () => {
    const res = await get('/api/recordings?organizationId=other_org');
    expect(res.status).toBe(400);
    expect(recordingQueries()).toEqual([]);
  });
});

describe('GET /api/recordings', () => {
  it.each([
    ['EMPLOYEE', 'r.uploaded_by_user_id = $2::bigint'],
    ['MANAGER', 'r.manager_employee_id'.replace('r.', 't.')],
    ['COMPANY_ADMIN', '$2::bigint IS NOT NULL'],
  ])('%s: the statements use the token\'s organization and user and this role\'s rule', async (role, fragment) => {
    db.role = role;
    db.total = '1';
    db.listRows = [ROW];

    const res = await get('/api/recordings');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 1 });
    const queries = recordingQueries();
    expect(queries).toHaveLength(2);
    for (const [sql, params] of queries) {
      expect(sql).toContain('r.organization_id = $1');
      expect(sql).toContain('r.deleted_at IS NULL');
      expect(sql).toContain(fragment);
      expect(params.slice(0, 2)).toEqual([ORGANIZATION_ID, USER_ID]);
    }
    if (role !== 'EMPLOYEE') {
      expect(queries[1]?.[0]).not.toContain('r.uploaded_by_user_id');
    }
  });

  it('returns rows without any storage detail', async () => {
    db.total = '1';
    db.listRows = [ROW];
    const res = await get('/api/recordings');
    expect(res.body.recordings[0]).toMatchObject({ recordingId: '101', analysisStatus: 'pending', employee: { employeeId: '00000000-0000-4000-8000-000000000055' } });
    expect(JSON.stringify(res.body)).not.toMatch(/storage|bucket|tenants\/|http|X-Amz/i);
  });

  it('page, pageSize and filters become bound parameters', async () => {
    await get('/api/recordings?page=2&pageSize=5&from=2026-11-01&to=2026-11-24&categoryId=2&uploadStatus=failed');
    const [listSql, listParams] = recordingQueries()[1] ?? ['', []];
    expect(listParams).toEqual([ORGANIZATION_ID, USER_ID, '2026-11-01', '2026-11-24', '2', 'failed', 5, 5]);
    expect(listSql).not.toContain('failed');
  });

  it('search is bound and sorting uses the selected allowlisted fields', async () => {
    await get('/api/recordings?search=Fake%20Employee&sortBy=filename&sortDirection=asc');
    const [listSql, listParams] = recordingQueries()[1] ?? ['', []];
    expect(listParams).toEqual([ORGANIZATION_ID, USER_ID, 'Fake Employee', 20, 0]);
    expect(listSql).toContain('strpos(lower(e.full_name), lower($3::text)) > 0');
    expect(listSql).toContain('ORDER BY lower(r.original_filename) ASC, r.recording_id DESC');
    expect(listSql).not.toContain('Fake Employee');
  });

  it.each([
    ['/api/recordings?search=100%25_', '100%_'],
    ['/api/recordings/employee-options?search=%25_', '%_'],
  ])('%s: a percent sign and an underscore are literal text in a bound parameter', async (path, literal) => {
    const res = await get(path);
    expect(res.status).toBe(200);
    for (const [sql, params] of recordingQueries()) {
      expect(sql).not.toMatch(/\bI?LIKE\b|\bESCAPE\b/i);
      expect(sql).not.toContain(literal);
      expect(params).toContain(literal);
    }
  });

  it.each([
    '/api/recordings?search=ab%00cd',
    '/api/recordings?search=ab%0Acd',
    '/api/recordings/employee-options?search=ab%00cd',
    '/api/recordings/employee-options?search=ab%1Fcd',
  ])('400 for %s: a control character is refused before any recording query', async (path) => {
    const res = await get(path);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', message: 'The request parameters are not valid.' });
    expect(recordingQueries()).toEqual([]);
  });

  it.each([
    ['EMPLOYEE', 'r.uploaded_by_user_id = $2::bigint'],
    ['MANAGER', 'employees m'],
    ['COMPANY_ADMIN', '$2::bigint IS NOT NULL'],
  ])('%s employee options remain limited to the caller-visible recording scope', async (role, scopeFragment) => {
    db.role = role;
    db.employeeOptionRows = [{ employee_id: '00000000-0000-4000-8000-000000000055', employee_code: 'D3V-EMP-02', full_name: 'Fake Employee' }];

    const res = await get('/api/recordings/employee-options?search=Fake');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      employees: [{ employeeId: '00000000-0000-4000-8000-000000000055', employeeCode: 'D3V-EMP-02', fullName: 'Fake Employee' }],
    });
    const queries = recordingQueries();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.[0]).toContain('r.organization_id = $1');
    expect(queries[0]?.[0]).toContain('r.deleted_at IS NULL');
    expect(queries[0]?.[0]).toContain(scopeFragment);
    expect(queries[0]?.[1]).toEqual([ORGANIZATION_ID, USER_ID, 'Fake', 50]);
    expect(JSON.stringify(res.body)).not.toMatch(/storage|bucket|tenants\/|http|X-Amz/i);
  });

  it.each([
    'page=0',
    'page=-1',
    'page=1.5',
    'page=abc',
    'page=',
    'page=1&page=2',
    'pageSize=101',
    'pageSize=0',
    'pageSize=2.5',
    'from=2026-02-30',
    'to=2999-01-01',
    'from=2026-11-20&to=2026-11-10',
    'categoryId=0',
    'employeeId=-3',
    'productServiceId=1e3',
    'uploadStatus=deleted',
    'search=F',
    'sortDirection=asc',
    'sort=asc',
  ])('400 for ?%s with no recording query', async (queryString) => {
    const res = await get(`/api/recordings?${queryString}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', message: 'The request parameters are not valid.' });
    expect(recordingQueries()).toEqual([]);
  });

  it.each(['', '?search=F', '?search=Fake&unexpected=true'])('400 for employee-options query %s before a recording query', async (query) => {
    const res = await get(`/api/recordings/employee-options${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', message: 'The request parameters are not valid.' });
    expect(recordingQueries()).toEqual([]);
  });

  it('503 with a generic message when the database fails', async () => {
    db.listError = new Error('fake database down');
    const res = await get('/api/recordings');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain('fake database down');
  });
});

describe('GET /api/recordings/:recordingId', () => {
  it('200 with the detail, canPlay, no duration and no storage detail', async () => {
    db.detailRows = [DETAIL_ROW];
    const res = await get('/api/recordings/101');
    expect(res.status).toBe(200);
    expect(res.body.recording).toMatchObject({ recordingId: '101', canPlay: true, durationSeconds: null, contentType: 'audio/wav', consentVersion: 'v1' });
    expect(JSON.stringify(res.body)).not.toMatch(/storage|bucket|tenants\/|X-Amz/i);
    const [sql, params] = recordingQueries()[0] ?? ['', []];
    expect(sql).toContain('r.organization_id = $1');
    expect(params).toEqual([ORGANIZATION_ID, USER_ID, '101']);
  });

  it('a missing recording and a hidden recording give the SAME 404 body', async () => {
    db.detailRows = [];
    const first = await get('/api/recordings/999');
    const second = await get('/api/recordings/12345678901');
    expect(first.status).toBe(404);
    expect(second.status).toBe(404);
    const strip = (body: { error: { code: string; message: string } }) => ({ code: body.error.code, message: body.error.message });
    expect(strip(first.body)).toEqual(strip(second.body));
  });

  it.each(['abc', '0', '01', '1.5', '-1', '1e3', '1234567890123456789'])('400 for the invalid id %s with no recording query', async (id) => {
    const res = await get(`/api/recordings/${id}`);
    expect(res.status).toBe(400);
    expect(recordingQueries()).toEqual([]);
  });
});

describe('POST /api/recordings/:recordingId/playback-url', () => {
  it('200 returns the link only after the audit event, in the required order, and never logs it', async () => {
    const res = await post('/api/recordings/101/playback-url');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      playback: { url: SIGNED_URL, expiresAt: '2026-11-26T05:05:00.000Z', expiresInSeconds: 300, contentType: 'audio/wav' },
    });
    expect(events).toEqual(['head', 'sign', 'audit']);
    // The signed link itself necessarily contains the object path (that is how an S3 link works), but
    // the answer has no separate bucket, key or storage field.
    expect(Object.keys(res.body.playback).sort()).toEqual(['contentType', 'expiresAt', 'expiresInSeconds', 'url']);
    expect(allLogs()).not.toMatch(/X-Amz|FAKESIGNATURE|tenants\/|fake-recordings-bucket|127\.0\.0\.1/);
  });

  it('the audit row names the role and the recording; its parameters hold no link or key', async () => {
    db.role = 'MANAGER';
    await post('/api/recordings/101/playback-url');
    const audit = recordingQueries().find(([sql]) => sql === playback.buildPlaybackAuditSql('MANAGER'));
    expect(audit?.[1].slice(0, 3)).toEqual([ORGANIZATION_ID, USER_ID, '101']);
    expect(JSON.parse(String(audit?.[1][3]))).toEqual({ role: 'MANAGER', expiresInSeconds: 300 });
    expect(JSON.stringify(audit?.[1])).not.toMatch(/X-Amz|tenants\//);
  });

  it('404 when the recording is missing or hidden: no object lookup, no link, no audit', async () => {
    db.lookupRows = [];
    const res = await post('/api/recordings/999/playback-url');
    expect(res.status).toBe(404);
    expect(events).toEqual([]);
  });

  it('409 for a failed upload: no object lookup, no link, no audit', async () => {
    db.lookupRows = [{ recording_id: '101', storage_key: KEY, mime_type: 'audio/wav', upload_status: 'failed' }];
    const res = await post('/api/recordings/101/playback-url');
    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe('This recording is not ready for playback.');
    expect(events).toEqual([]);
  });

  it('503 and no link or audit when the object is missing', async () => {
    mocks.head.mockResolvedValue(null);
    const res = await post('/api/recordings/101/playback-url');
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(JSON.stringify(res.body)).not.toMatch(/X-Amz|tenants\//);
    expect(events).toEqual([]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('503 and no link or audit when storage is unavailable, and the log keeps only safe diagnostics', async () => {
    mocks.head.mockRejectedValue(new storageErrors.StorageUnavailableError({ sdkErrorName: 'Error', systemCode: 'ECONNREFUSED' }));
    const res = await post('/api/recordings/101/playback-url');
    expect(res.status).toBe(503);
    expect(events).toEqual([]);
    expect(vi.mocked(loggerModule.logger.warn)).toHaveBeenCalledWith(
      expect.objectContaining({ storageFailure: 'unavailable', systemCode: 'ECONNREFUSED' }),
      'Recording playback failed',
    );
    expect(allLogs()).not.toMatch(/tenants\/|fake-recordings-bucket/);
  });

  it('503 and NO link in the answer when the audit event cannot be written', async () => {
    db.auditError = new Error('fake audit failure');
    const res = await post('/api/recordings/101/playback-url');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/X-Amz|FAKESIGNATURE|127\.0\.0\.1|fake audit failure/);
    expect(events).toEqual(['head', 'sign', 'audit']);
  });

  it.each(['abc', '0', '1.5', '-1'])('400 for the invalid id %s, with no query and no storage call', async (id) => {
    const res = await post(`/api/recordings/${id}/playback-url`);
    expect(res.status).toBe(400);
    expect(recordingQueries()).toEqual([]);
    expect(events).toEqual([]);
  });
});
