/**
 * Endpoint tests for the Day 3 API: POST /api/recordings, GET /api/recordings/mine (C10) and
 * GET /api/call-categories, GET /api/product-services (C11). Y6: only synthetic audio.
 *
 * The real Express app runs, with the real authentication, tenant and role middleware, the real
 * upload reader, the validation and the central error handler. Only the token verification, the
 * database module and the recording store are fakes: the fake database answers the authentication
 * re-check with an account of the role under test, and the recording queries with fabricated rows.
 * No database, RustFS, network or .env access: fabricated environment values are set with
 * vi.stubEnv before any module is loaded. All identities and values are fabricated.
 */
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { syntheticWav, textBytes } from '../helpers/synthetic-audio.js';

const mocks = vi.hoisted(() => ({
  verifyTenantAccessToken: vi.fn(),
  withTenantTransaction: vi.fn(),
  query: vi.fn(),
  prepareLoginService: vi.fn(),
  put: vi.fn(),
  head: vi.fn(),
  remove: vi.fn(),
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
vi.mock('../../src/storage/s3.service.js', () => ({
  getRecordingStore: () => ({
    target: { provider: 'rustfs', bucket: 'fake-recordings-bucket' },
    putRecordingObject: mocks.put,
    headRecordingObject: mocks.head,
    deleteRecordingObject: mocks.remove,
  }),
}));

type AppModule = typeof import('../../src/app.js');
type ServiceModule = typeof import('../../src/modules/recordings/recordings.service.js');
type LookupsModule = typeof import('../../src/modules/lookups/lookups.service.js');
type LoggerModule = typeof import('../../src/common/logger.js');
let appModule: AppModule;
let service: ServiceModule;
let lookups: LookupsModule;
let loggerModule: LoggerModule;

const TOKEN = 'fakeheader.fakepayload.fake-signature_c10';
const AUTH_HEADER = `Bearer ${TOKEN}`;
const ORGANIZATION_ID = 'org_fake_c10';
const CLAIMS = {
  userId: '4242',
  organizationId: ORGANIZATION_ID,
  roleCode: 'EMPLOYEE',
  tokenId: '6a1f0c2e-4b7d-4e9a-8c3b-1d2e3f4a5b6c',
  issuedAt: 1_800_000_000,
  expiresAt: 1_800_000_900,
};
const WAV = syntheticWav({ seconds: 0.5 });
const UPLOADED_AT = new Date('2026-11-25T14:00:05.000Z');
const CREATED_AT = new Date('2026-11-25T14:00:00.000Z');
const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** What the fake database returns; reset before every test. */
const db: {
  role: string;
  categoryRows: unknown[];
  duplicateRows: unknown[];
  storageRows: unknown[];
  listRows: unknown[];
  listError: unknown;
  lookupError: unknown;
} = { role: 'EMPLOYEE', categoryRows: [], duplicateRows: [], storageRows: [], listRows: [], listError: undefined, lookupError: undefined };

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0c10',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password-recordings-test',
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
  service = await import('../../src/modules/recordings/recordings.service.js');
  lookups = await import('../../src/modules/lookups/lookups.service.js');
  appModule = await import('../../src/app.js');
});

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  db.role = 'EMPLOYEE';
  db.categoryRows = [{ category_name: 'Fake Category' }];
  db.duplicateRows = [];
  db.storageRows = []; // no current subscription: unlimited
  db.listRows = [];
  db.listError = undefined;
  db.lookupError = undefined;
  mocks.prepareLoginService.mockResolvedValue(undefined);
  mocks.verifyTenantAccessToken.mockResolvedValue(CLAIMS);
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('AS user_status')) {
      return {
        rows: [
          {
            user_status: 'active',
            role_code: db.role,
            organization_status: 'active',
            employment_status: db.role === 'COMPANY_ADMIN' ? null : 'active',
          },
        ],
      };
    }
    switch (sql) {
      case service.FIND_UPLOADER_EMPLOYEE_SQL:
        return { rows: [{ employee_id: '55' }] };
      case service.FIND_ACTIVE_CATEGORY_SQL:
        return { rows: db.categoryRows };
      case service.FIND_ACTIVE_PRODUCT_SERVICE_SQL:
        return { rows: [{ product_service_name: 'Fake Product' }] };
      case service.FIND_UPLOADED_DUPLICATE_SQL:
        return { rows: db.duplicateRows };
      case service.STORAGE_LIMIT_SQL:
        return { rows: db.storageRows };
      case service.RECORDINGS_LOCK_SQL:
        return { rows: [{ pg_advisory_xact_lock: '' }] };
      case service.INSERT_UPLOADING_RECORDING_SQL:
        return { rows: [{ recording_id: '101' }] };
      case service.MARK_RECORDING_UPLOADED_SQL:
        return {
          rows: [
            {
              recording_id: '101',
              original_filename: 'call.wav',
              recording_date: '2026-11-24',
              upload_status: 'uploaded',
              recording_status: 'uploaded',
              file_size_bytes: String(WAV.length),
              uploaded_at: UPLOADED_AT,
              created_at: CREATED_AT,
            },
          ],
        };
      case service.MARK_RECORDING_FAILED_SQL:
        return { rows: [], rowCount: 1 };
      case service.LIST_OWN_RECORDINGS_SQL:
        if (db.listError !== undefined) {
          throw db.listError;
        }
        return { rows: db.listRows };
      case lookups.LIST_ACTIVE_CALL_CATEGORIES_SQL:
        if (db.lookupError !== undefined) {
          throw db.lookupError;
        }
        return { rows: [{ id: '7', name: 'Fake Category' }] };
      case lookups.LIST_ACTIVE_PRODUCT_SERVICES_SQL:
        return { rows: [{ id: '9', name: 'Fake Product' }] };
      default:
        throw new Error('unexpected SQL in test');
    }
  });
  mocks.put.mockResolvedValue({});
  mocks.head.mockResolvedValue({ sizeBytes: WAV.length, contentType: 'audio/wav' });
  mocks.remove.mockResolvedValue(undefined);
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

const recordingQueries = (): string[] =>
  mocks.query.mock.calls.map(([sql]) => sql as string).filter((sql) => !sql.includes('AS user_status'));

/** A complete, valid upload of a synthetic WAV (the browser claims a wrong type on purpose). */
const validUpload = (overrides: Record<string, string | null> = {}) => {
  const fields: Record<string, string | null> = {
    recordingDate: '2026-11-24',
    categoryId: '7',
    productServiceId: '9',
    customerReference: 'C-418',
    consentAccepted: 'true',
    ...overrides,
  };
  let req = request(appModule.app).post('/api/recordings').set('Authorization', AUTH_HEADER);
  for (const [name, value] of Object.entries(fields)) {
    if (value !== null) {
      req = req.field(name, value);
    }
  }
  return req;
};

describe('access control', () => {
  it('401 without a token, with no-store, and no recording query or storage call', async () => {
    const res = await request(appModule.app).post('/api/recordings').attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(recordingQueries()).toEqual([]);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it.each(['COMPANY_ADMIN', 'MANAGER'])('403 for %s on every Day 3 route (employees only)', async (role) => {
    db.role = role;
    const responses = [
      await validUpload().attach('audioFile', WAV, 'call.wav'),
      await request(appModule.app).get('/api/recordings/mine').set('Authorization', AUTH_HEADER),
      await request(appModule.app).get('/api/call-categories').set('Authorization', AUTH_HEADER),
      await request(appModule.app).get('/api/product-services').set('Authorization', AUTH_HEADER),
    ];
    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(recordingQueries()).toEqual([]);
    expect(mocks.put).not.toHaveBeenCalled();
  });
});

describe('POST /api/recordings', () => {
  it('201: measures the duration of the file and stores it with the row (a 0.5 second WAV)', async () => {
    const res = await validUpload().attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(201);
    const insert = mocks.query.mock.calls.find(([sql]) => sql === service.INSERT_UPLOADING_RECORDING_SQL);
    expect(insert?.[1]?.[17]).toBeCloseTo(0.5, 2);
  });

  it('201: stores a synthetic WAV with the server-chosen type; the answer has no bucket, key or URL', async () => {
    const res = await validUpload().attach('audioFile', WAV, { filename: 'call.wav', contentType: 'video/mp4' });

    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      recording: {
        recordingId: '101',
        originalFilename: 'call.wav',
        recordingDate: '2026-11-24',
        categoryName: 'Fake Category',
        productServiceName: 'Fake Product',
        uploadStatus: 'uploaded',
        recordingStatus: 'uploaded',
        fileSizeBytes: WAV.length,
        uploadedAt: '2026-11-25T14:00:05.000Z',
        createdAt: '2026-11-25T14:00:00.000Z',
      },
    });
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(mocks.put.mock.calls[0]?.[0]).toMatchObject({ organizationId: ORGANIZATION_ID, sizeBytes: WAV.length, contentType: 'audio/wav' });
    const text = JSON.stringify(res.body);
    for (const hidden of ['fake-recordings-bucket', 'tenants/', 'http', 'storage']) {
      expect(text).not.toContain(hidden);
    }
  });

  it.each([
    ['a text file renamed to .mp3', textBytes(), 'call.mp3', 415, 'The file content does not match an MP3, WAV, M4A or AAC audio file.'],
    ['a WAV renamed to .mp3', WAV, 'call.mp3', 415, 'The file content does not match an MP3, WAV, M4A or AAC audio file.'],
    ['an unsupported extension', WAV, 'call.flac', 415, 'Only MP3, WAV, M4A and AAC audio files can be uploaded.'],
    ['an executable disguised by a double extension', WAV, 'call.mp3.exe', 415, 'Only MP3, WAV, M4A and AAC audio files can be uploaded.'],
    ['an empty file', Buffer.alloc(0), 'call.wav', 422, 'The audio file is empty.'],
  ])('refuses %s before any database or storage work', async (_label, bytes, name, status, message) => {
    const res = await validUpload().attach('audioFile', bytes, name);

    expect(res.status).toBe(status);
    expect(res.body.error.message).toBe(message);
    expect(recordingQueries()).toEqual([]);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('400 when no file is sent', async () => {
    const res = await validUpload();
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Choose an audio file to upload.');
  });

  it.each([
    ['no consent', { consentAccepted: null }, 'Confirm the recording consent declaration before uploading.'],
    ['a future call date', { recordingDate: '2999-01-01' }, 'The call date cannot be in the future.'],
    ['an organization chosen by the client', { organizationId: 'other_org' }, 'Check the recording details: the call date, call category and product or service are required.'],
    ['a missing category', { categoryId: null }, 'Check the recording details: the call date, call category and product or service are required.'],
  ])('422 for %s, before any database or storage work', async (_label, overrides, message) => {
    const res = await validUpload(overrides).attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe(message);
    expect(recordingQueries()).toEqual([]);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('422 for a category that is not active in the organization (nothing saved)', async () => {
    db.categoryRows = [];
    const res = await validUpload().attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe('Choose an active call category and product or service.');
    expect(recordingQueries()).not.toContain(service.INSERT_UPLOADING_RECORDING_SQL);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('409 for a file that was already uploaded (nothing saved)', async () => {
    db.duplicateRows = [{ recording_id: '7' }];
    const res = await validUpload().attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(409);
    expect(res.body.error.message).toBe('This recording has already been uploaded.');
    expect(recordingQueries()).not.toContain(service.INSERT_UPLOADING_RECORDING_SQL);
  });

  it('409 LIMIT_EXCEEDED when the upload would exceed the plan storage limit (nothing saved, nothing stored)', async () => {
    db.storageRows = [{ storage_limit_bytes: '10', used_bytes: '0' }];
    const res = await validUpload().attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'LIMIT_EXCEEDED', message: "Your plan's storage limit has been reached. Please contact your platform administrator." });
    expect(recordingQueries()).not.toContain(service.INSERT_UPLOADING_RECORDING_SQL);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('503 when storage fails: the object is removed, the row is marked failed, and the log has no key', async () => {
    const { StorageUnavailableError } = await import('../../src/storage/storage-errors.js');
    mocks.put.mockRejectedValue(new StorageUnavailableError({ sdkErrorName: 'Error', systemCode: 'ECONNREFUSED' }));

    const res = await validUpload().attach('audioFile', WAV, 'call.wav');

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(recordingQueries()).toContain(service.MARK_RECORDING_FAILED_SQL);
    const warn = vi.mocked(loggerModule.logger.warn);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ storageFailure: 'unavailable', systemCode: 'ECONNREFUSED' }),
      'Recording storage request failed',
    );
    const logged = JSON.stringify(LOG_METHODS.flatMap((method) => vi.mocked(loggerModule.logger[method]).mock.calls));
    expect(logged).not.toContain('tenants/');
    expect(logged).not.toContain('call.wav');
  });

  it('415 for a JSON body', async () => {
    const res = await request(appModule.app)
      .post('/api/recordings')
      .set('Authorization', AUTH_HEADER)
      .send({ audioFile: 'not a file' });

    expect(res.status).toBe(415);
    expect(recordingQueries()).toEqual([]);
  });
});

describe('GET /api/recordings/mine', () => {
  it('200 with the employee\'s own uploads', async () => {
    db.listRows = [
      {
        recording_id: '101',
        original_filename: 'call.wav',
        recording_date: '2026-11-24',
        category_name: 'Fake Category',
        product_service_name: 'Fake Product',
        upload_status: 'uploaded',
        recording_status: 'uploaded',
        file_size_bytes: '8044',
        uploaded_at: UPLOADED_AT,
        created_at: CREATED_AT,
      },
    ];
    const res = await request(appModule.app).get('/api/recordings/mine').set('Authorization', AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.recordings).toHaveLength(1);
    expect(res.body.recordings[0]).toMatchObject({ recordingId: '101', uploadStatus: 'uploaded', fileSizeBytes: 8044 });
    const listCall = mocks.query.mock.calls.find(([sql]) => sql === service.LIST_OWN_RECORDINGS_SQL);
    expect(listCall?.[1]).toEqual([ORGANIZATION_ID, '4242']);
  });

  it('503 when the database cannot be used', async () => {
    db.listError = new Error('fake database down');
    const res = await request(appModule.app).get('/api/recordings/mine').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(503);
  });
});

describe('GET /api/call-categories and /api/product-services', () => {
  it('200 with the active items of the organization only', async () => {
    const categories = await request(appModule.app).get('/api/call-categories').set('Authorization', AUTH_HEADER);
    const products = await request(appModule.app).get('/api/product-services').set('Authorization', AUTH_HEADER);

    expect(categories.status).toBe(200);
    expect(categories.body).toEqual({ categories: [{ id: '7', name: 'Fake Category' }] });
    expect(products.status).toBe(200);
    expect(products.body).toEqual({ productServices: [{ id: '9', name: 'Fake Product' }] });
    expect(categories.headers['cache-control']).toBe('no-store');
    const lookupCalls = mocks.query.mock.calls.filter(
      ([sql]) => sql === lookups.LIST_ACTIVE_CALL_CATEGORIES_SQL || sql === lookups.LIST_ACTIVE_PRODUCT_SERVICES_SQL,
    );
    expect(lookupCalls.map(([, params]) => params)).toEqual([[ORGANIZATION_ID], [ORGANIZATION_ID]]);
    expect(lookups.LIST_ACTIVE_CALL_CATEGORIES_SQL).toContain("status = 'active'");
    expect(lookups.LIST_ACTIVE_PRODUCT_SERVICES_SQL).toContain("status = 'active'");
  });

  it('503 when the database cannot be used', async () => {
    db.lookupError = new Error('fake database down');
    const res = await request(appModule.app).get('/api/call-categories').set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(503);
  });

  it('400 when the client names an organization in the query string', async () => {
    const res = await request(appModule.app)
      .get('/api/call-categories?organizationId=other_org')
      .set('Authorization', AUTH_HEADER);
    expect(res.status).toBe(400);
  });
});
