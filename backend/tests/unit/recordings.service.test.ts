/**
 * Unit tests for src/modules/recordings/recordings.service.ts (Day 3, C10).
 *
 * The database module is a complete fake (withTenantTransaction runs the work with a fake client
 * that records every statement), the recording store is a fake, and the logger is a fake. No
 * database, RustFS, network or .env access. All values are fabricated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  withTenantTransaction: vi.fn(),
  query: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock('../../src/database/connection.js', () => ({ withTenantTransaction: mocks.withTenantTransaction }));
vi.mock('../../src/common/logger.js', () => ({
  logger: { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: mocks.logWarn, error: mocks.logError, fatal: vi.fn() },
}));

import {
  DuplicateRecordingError,
  FIND_ACTIVE_CATEGORY_SQL,
  FIND_ACTIVE_PRODUCT_SERVICE_SQL,
  FIND_UPLOADED_DUPLICATE_SQL,
  FIND_UPLOADER_EMPLOYEE_SQL,
  INSERT_UPLOADING_RECORDING_SQL,
  LIST_OWN_RECORDINGS_SQL,
  MARK_RECORDING_FAILED_SQL,
  MARK_RECORDING_UPLOADED_SQL,
  RECORDINGS_LOCK_SQL,
  RecordingLookupError,
  STORAGE_LIMIT_SQL,
  StorageLimitExceededError,
  UnexpectedRecordingRowError,
  UploaderNotEmployeeError,
  listOwnRecordings,
  uploadRecording,
} from '../../src/modules/recordings/recordings.service.js';
import type { RecordingStore } from '../../src/storage/s3.service.js';
import { StorageIntegrityError, StorageUnavailableError } from '../../src/storage/storage-errors.js';

const CONTEXT = { organizationId: 'org_fake_c10', userId: '4242' } as const;
const KEY = 'tenants/org_fake_c10/recordings/2026/11/0f8fad5b-d9cb-469f-a165-70867728950e.wav';
const SHA = 'ab'.repeat(32);
const SIZE = 8_044;
const UPLOADED_AT = new Date('2026-11-25T14:00:05.000Z');
const CREATED_AT = new Date('2026-11-25T14:00:00.000Z');

const UPLOAD = {
  fields: { recordingDate: '2026-11-24', categoryId: '7', productServiceId: '9', customerReference: 'C-418', callOutcome: null },
  file: {
    path: '/fake/temp/recording.upload',
    originalFilename: 'call.wav',
    extension: 'wav',
    mimeType: 'audio/wav',
    sizeBytes: SIZE,
    sha256: SHA,
  },
} as const;

const UPLOADED_ROW = {
  recording_id: '101',
  original_filename: 'call.wav',
  recording_date: '2026-11-24',
  upload_status: 'uploaded',
  recording_status: 'uploaded',
  file_size_bytes: String(SIZE),
  uploaded_at: UPLOADED_AT,
  created_at: CREATED_AT,
};

const SUMMARY = {
  recordingId: '101',
  originalFilename: 'call.wav',
  recordingDate: '2026-11-24',
  categoryName: 'Fake Category',
  productServiceName: 'Fake Product',
  uploadStatus: 'uploaded',
  recordingStatus: 'uploaded',
  fileSizeBytes: SIZE,
  uploadedAt: '2026-11-25T14:00:05.000Z',
  createdAt: '2026-11-25T14:00:00.000Z',
};

/** What the fake database returns; reset before every test. */
const db: {
  employeeRows: unknown[];
  categoryRows: unknown[];
  productRows: unknown[];
  duplicateRows: unknown[];
  markUploadedRows: unknown[];
  markUploadedError: unknown;
  markFailedError: unknown;
  listRows: unknown[];
  storageRows: unknown[][]; // successive answers of the storage-limit query (the last one repeats)
} = {
  employeeRows: [],
  categoryRows: [],
  productRows: [],
  duplicateRows: [],
  markUploadedRows: [],
  markUploadedError: undefined,
  markFailedError: undefined,
  listRows: [],
  storageRows: [[]],
};

let storageCalls = 0;
let store: {
  target: RecordingStore['target'];
  putRecordingObject: ReturnType<typeof vi.fn>;
  headRecordingObject: ReturnType<typeof vi.fn>;
  deleteRecordingObject: ReturnType<typeof vi.fn>;
};

const upload = () => uploadRecording(CONTEXT, UPLOAD, store as unknown as RecordingStore, { newKey: () => KEY });
const executed = (): string[] => mocks.query.mock.calls.map(([sql]) => sql as string);
const paramsOf = (sql: string): unknown[] | undefined => mocks.query.mock.calls.find(([text]) => text === sql)?.[1] as unknown[] | undefined;

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  db.employeeRows = [{ employee_id: '55' }];
  db.categoryRows = [{ category_name: 'Fake Category' }];
  db.productRows = [{ product_service_name: 'Fake Product' }];
  db.duplicateRows = [];
  db.markUploadedRows = [UPLOADED_ROW];
  db.markUploadedError = undefined;
  db.markFailedError = undefined;
  db.listRows = [];
  db.storageRows = [[]]; // no current subscription: unlimited
  storageCalls = 0;
  mocks.withTenantTransaction.mockImplementation(
    async (_context: unknown, work: (client: { query: typeof mocks.query }) => Promise<unknown>) => work({ query: mocks.query }),
  );
  mocks.query.mockImplementation(async (sql: string) => {
    switch (sql) {
      case FIND_UPLOADER_EMPLOYEE_SQL:
        return { rows: db.employeeRows };
      case FIND_ACTIVE_CATEGORY_SQL:
        return { rows: db.categoryRows };
      case FIND_ACTIVE_PRODUCT_SERVICE_SQL:
        return { rows: db.productRows };
      case FIND_UPLOADED_DUPLICATE_SQL:
        return { rows: db.duplicateRows };
      case STORAGE_LIMIT_SQL: {
        const answer = db.storageRows[Math.min(storageCalls, db.storageRows.length - 1)] ?? [];
        storageCalls += 1;
        return { rows: answer };
      }
      case RECORDINGS_LOCK_SQL:
        return { rows: [{ pg_advisory_xact_lock: '' }] };
      case INSERT_UPLOADING_RECORDING_SQL:
        return { rows: [{ recording_id: '101' }] };
      case MARK_RECORDING_UPLOADED_SQL:
        if (db.markUploadedError !== undefined) {
          throw db.markUploadedError;
        }
        return { rows: db.markUploadedRows };
      case MARK_RECORDING_FAILED_SQL:
        if (db.markFailedError !== undefined) {
          throw db.markFailedError;
        }
        return { rows: [], rowCount: 1 };
      case LIST_OWN_RECORDINGS_SQL:
        return { rows: db.listRows };
      default:
        throw new Error('unexpected SQL in test');
    }
  });
  store = {
    target: { provider: 'rustfs', bucket: 'fake-recordings-bucket' },
    putRecordingObject: vi.fn(async () => ({ provider: 'rustfs', bucket: 'fake-recordings-bucket', key: KEY, sizeBytes: SIZE })),
    headRecordingObject: vi.fn(async () => ({ sizeBytes: SIZE, contentType: 'audio/wav' })),
    deleteRecordingObject: vi.fn(async () => undefined),
  };
});

describe('SQL', () => {
  it('limits every statement to the organization and never deletes rows', () => {
    for (const sql of [
      FIND_UPLOADER_EMPLOYEE_SQL,
      FIND_ACTIVE_CATEGORY_SQL,
      FIND_ACTIVE_PRODUCT_SERVICE_SQL,
      FIND_UPLOADED_DUPLICATE_SQL,
      MARK_RECORDING_UPLOADED_SQL,
      MARK_RECORDING_FAILED_SQL,
      LIST_OWN_RECORDINGS_SQL,
    ]) {
      expect(sql).toContain('organization_id = $1');
      expect(sql).not.toMatch(/\bDELETE\b/i);
    }
    expect(INSERT_UPLOADING_RECORDING_SQL).not.toMatch(/\bDELETE\b/i);
    expect(LIST_OWN_RECORDINGS_SQL).toContain('r.uploaded_by_user_id = $2');
    expect(LIST_OWN_RECORDINGS_SQL).toContain('LIMIT 20');
  });

  it('only ever moves a row out of "uploading"', () => {
    expect(MARK_RECORDING_UPLOADED_SQL).toContain("upload_status = 'uploading'");
    expect(MARK_RECORDING_FAILED_SQL).toContain("upload_status = 'uploading'");
  });
});

describe('uploadRecording: success', () => {
  it('checks, reserves the row, stores and verifies the object, then marks the row uploaded', async () => {
    await expect(upload()).resolves.toEqual(SUMMARY);

    expect(executed()).toEqual([
      FIND_UPLOADER_EMPLOYEE_SQL,
      FIND_ACTIVE_CATEGORY_SQL,
      FIND_ACTIVE_PRODUCT_SERVICE_SQL,
      FIND_UPLOADED_DUPLICATE_SQL,
      STORAGE_LIMIT_SQL,
      INSERT_UPLOADING_RECORDING_SQL,
      MARK_RECORDING_UPLOADED_SQL,
    ]);
    expect(paramsOf(STORAGE_LIMIT_SQL)).toEqual(['org_fake_c10']);
    // Two separate transactions, both with the authenticated context only.
    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(2);
    for (const [context] of mocks.withTenantTransaction.mock.calls) {
      expect(context).toEqual(CONTEXT);
    }
    expect(paramsOf(FIND_UPLOADER_EMPLOYEE_SQL)).toEqual(['org_fake_c10', '4242']);
    expect(paramsOf(INSERT_UPLOADING_RECORDING_SQL)).toEqual([
      'org_fake_c10',
      '55',
      '4242',
      'call.wav',
      '2026-11-24',
      'C-418',
      '7',
      '9',
      null,
      'v1',
      'rustfs',
      'fake-recordings-bucket',
      KEY,
      'audio/wav',
      'wav',
      SIZE,
      SHA,
      null, // duration: not measured in this fixture
    ]);
    expect(paramsOf(MARK_RECORDING_UPLOADED_SQL)).toEqual(['org_fake_c10', '101']);
    expect(store.putRecordingObject).toHaveBeenCalledWith({
      organizationId: 'org_fake_c10',
      key: KEY,
      filePath: '/fake/temp/recording.upload',
      sizeBytes: SIZE,
      contentType: 'audio/wav',
    });
    expect(store.headRecordingObject).toHaveBeenCalledWith('org_fake_c10', KEY);
    expect(store.deleteRecordingObject).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('the row is reserved before the object is stored', async () => {
    const order: string[] = [];
    mocks.query.mockImplementationOnce(async () => {
      order.push('db');
      return { rows: db.employeeRows };
    });
    store.putRecordingObject.mockImplementationOnce(async () => {
      order.push('storage');
      return {};
    });
    await upload();
    expect(order).toEqual(['db', 'storage']);
  });
});

describe('uploadRecording: duration of the recording', () => {
  const durationParam = (): unknown => paramsOf(INSERT_UPLOADING_RECORDING_SQL)?.[17];

  it('stores the measured duration with the reserved row', async () => {
    await uploadRecording(CONTEXT, { ...UPLOAD, durationSeconds: 125.5 }, store as unknown as RecordingStore, { newKey: () => KEY });

    expect(durationParam()).toBe(125.5);
    expect(INSERT_UPLOADING_RECORDING_SQL).toContain('duration_seconds');
    expect(INSERT_UPLOADING_RECORDING_SQL).toContain('$18');
  });

  it.each([['an unknown duration (null)', { ...UPLOAD, durationSeconds: null }], ['no duration at all', UPLOAD]])('stores NULL for %s and the upload still succeeds', async (_label, input) => {
    await expect(uploadRecording(CONTEXT, input, store as unknown as RecordingStore, { newKey: () => KEY })).resolves.toEqual(SUMMARY);

    expect(durationParam()).toBeNull();
  });
});

describe('uploadRecording: plan storage limit', () => {
  const limited = (limit: unknown, used: unknown) => [{ storage_limit_bytes: limit, used_bytes: used }];

  it('an organization without a limit takes no lock and reads the limit once', async () => {
    await upload();

    expect(executed()).not.toContain(RECORDINGS_LOCK_SQL);
    expect(executed().filter((sql) => sql === STORAGE_LIMIT_SQL)).toHaveLength(1);
  });

  it.each([
    ['no subscription row', [[]]],
    ['a NULL limit (unlimited)', [limited(null, '999999999999')]],
  ])('allows the upload for %s', async (_label, rows) => {
    db.storageRows = rows;

    await expect(upload()).resolves.toEqual(SUMMARY);
    expect(executed()).not.toContain(RECORDINGS_LOCK_SQL);
  });

  it.each([
    ['plenty of room', '1000000', '0'],
    ['a file that exactly fills the limit', String(SIZE + 100), '100'],
  ])('allows the upload with %s: locks the organization, reads again under the lock, then reserves', async (_label, limit, used) => {
    db.storageRows = [limited(limit, used)];

    await expect(upload()).resolves.toEqual(SUMMARY);

    const order = executed();
    expect(order.filter((sql) => sql === STORAGE_LIMIT_SQL)).toHaveLength(2);
    expect(order.indexOf(RECORDINGS_LOCK_SQL)).toBeGreaterThan(order.indexOf(STORAGE_LIMIT_SQL));
    expect(order.lastIndexOf(STORAGE_LIMIT_SQL)).toBeGreaterThan(order.indexOf(RECORDINGS_LOCK_SQL));
    expect(order.indexOf(INSERT_UPLOADING_RECORDING_SQL)).toBeGreaterThan(order.lastIndexOf(STORAGE_LIMIT_SQL));
    expect(paramsOf(RECORDINGS_LOCK_SQL)).toEqual(['recordings.write:org_fake_c10']);
  });

  it.each([
    ['one byte over the limit', String(SIZE + 99), '100'],
    ['already over the limit (the limit was lowered)', '500', '9000'],
    ['a limit of 0', '0', '0'],
  ])('refuses %s: nothing reserved, nothing stored', async (_label, limit, used) => {
    db.storageRows = [limited(limit, used)];

    await expect(upload()).rejects.toBeInstanceOf(StorageLimitExceededError);

    expect(executed()).not.toContain(INSERT_UPLOADING_RECORDING_SQL);
    expect(store.putRecordingObject).not.toHaveBeenCalled();
    expect(store.deleteRecordingObject).not.toHaveBeenCalled();
  });

  it('uses the answer read UNDER the lock: another upload that took the space meanwhile refuses this one', async () => {
    db.storageRows = [limited('20000', '0'), limited('20000', '15000')];

    await expect(upload()).rejects.toBeInstanceOf(StorageLimitExceededError);
    expect(executed()).not.toContain(INSERT_UPLOADING_RECORDING_SQL);
  });

  it('handles sizes beyond 2^53 exactly (BIGINT values arrive as text)', async () => {
    db.storageRows = [limited('9223372036854775807', '9223372036854775806')];

    await expect(upload()).rejects.toBeInstanceOf(StorageLimitExceededError);
  });

  it.each([
    ['a non-numeric limit', limited('lots', '0')],
    ['a missing used value', [{ storage_limit_bytes: '1000' }]],
    ['a negative number', limited('-5', '0')],
    ['two subscription rows', [...limited('1000', '0'), ...limited('1000', '0')]],
  ])('fails closed on %s: nothing is saved', async (_label, rows) => {
    db.storageRows = [rows];

    await expect(upload()).rejects.toBeInstanceOf(UnexpectedRecordingRowError);
    expect(executed()).not.toContain(INSERT_UPLOADING_RECORDING_SQL);
    expect(store.putRecordingObject).not.toHaveBeenCalled();
  });

  it('is checked after the input checks (a duplicate is reported first)', async () => {
    db.duplicateRows = [{ recording_id: '7' }];
    db.storageRows = [limited('0', '0')];

    await expect(upload()).rejects.toBeInstanceOf(DuplicateRecordingError);
    expect(executed()).not.toContain(STORAGE_LIMIT_SQL);
  });

  it('counts stored and in-flight uploads, not failed or deleted ones', () => {
    expect(STORAGE_LIMIT_SQL).toContain('r.deleted_at IS NULL');
    expect(STORAGE_LIMIT_SQL).toContain("r.upload_status = 'uploaded'");
    expect(STORAGE_LIMIT_SQL).toContain("r.upload_status = 'uploading'");
    expect(STORAGE_LIMIT_SQL).not.toContain("'failed'");
    expect(STORAGE_LIMIT_SQL).toContain('organization_id = $1');
  });
});

describe('uploadRecording: refused before anything is saved', () => {
  it.each([
    ['no active employee record', () => (db.employeeRows = []), UploaderNotEmployeeError],
    ['an inactive or foreign category', () => (db.categoryRows = []), RecordingLookupError],
    ['an inactive or foreign product/service', () => (db.productRows = []), RecordingLookupError],
    ['a duplicate of an uploaded recording', () => (db.duplicateRows = [{ recording_id: '7' }]), DuplicateRecordingError],
  ])('%s', async (_label, arrange, expected) => {
    arrange();

    await expect(upload()).rejects.toBeInstanceOf(expected);

    expect(executed()).not.toContain(INSERT_UPLOADING_RECORDING_SQL);
    expect(store.putRecordingObject).not.toHaveBeenCalled();
    expect(store.deleteRecordingObject).not.toHaveBeenCalled();
  });
});

describe('uploadRecording: failures after the row was reserved', () => {
  it('storage failure: deletes the object, marks the row failed, passes the error on', async () => {
    const failure = new StorageUnavailableError();
    store.putRecordingObject.mockRejectedValue(failure);

    await expect(upload()).rejects.toBe(failure);

    expect(store.deleteRecordingObject).toHaveBeenCalledTimes(1);
    expect(store.deleteRecordingObject).toHaveBeenCalledWith('org_fake_c10', KEY);
    expect(paramsOf(MARK_RECORDING_FAILED_SQL)).toEqual(['org_fake_c10', '101', 'storage_upload_failed']);
    expect(executed()).not.toContain(MARK_RECORDING_UPLOADED_SQL);
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it.each([
    ['the object is missing after the upload', null],
    ['the stored size differs', { sizeBytes: SIZE - 1, contentType: 'audio/wav' }],
  ])('verification failure (%s): integrity error and the same clean-up', async (_label, stored) => {
    store.headRecordingObject.mockResolvedValue(stored);

    await expect(upload()).rejects.toBeInstanceOf(StorageIntegrityError);

    expect(store.deleteRecordingObject).toHaveBeenCalledWith('org_fake_c10', KEY);
    expect(paramsOf(MARK_RECORDING_FAILED_SQL)).toEqual(['org_fake_c10', '101', 'storage_upload_failed']);
  });

  it('database failure when marking uploaded: deletes the object and marks the row failed', async () => {
    const failure = new Error('fake connection lost');
    db.markUploadedError = failure;

    await expect(upload()).rejects.toBe(failure);

    expect(store.deleteRecordingObject).toHaveBeenCalledWith('org_fake_c10', KEY);
    expect(paramsOf(MARK_RECORDING_FAILED_SQL)).toEqual(['org_fake_c10', '101', 'database_update_failed']);
  });

  it('no row updated when marking uploaded: unexpected-row error and the same clean-up', async () => {
    db.markUploadedRows = [];

    await expect(upload()).rejects.toBeInstanceOf(UnexpectedRecordingRowError);

    expect(paramsOf(MARK_RECORDING_FAILED_SQL)).toEqual(['org_fake_c10', '101', 'database_update_failed']);
  });

  it('retries the object delete once', async () => {
    store.putRecordingObject.mockRejectedValue(new StorageUnavailableError());
    store.deleteRecordingObject.mockRejectedValueOnce(new StorageUnavailableError()).mockResolvedValueOnce(undefined);

    await expect(upload()).rejects.toBeInstanceOf(StorageUnavailableError);

    expect(store.deleteRecordingObject).toHaveBeenCalledTimes(2);
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('when the clean-up also fails, logs ONE entry with the recording id only and still passes the original error on', async () => {
    const failure = new StorageUnavailableError();
    store.putRecordingObject.mockRejectedValue(failure);
    store.deleteRecordingObject.mockRejectedValue(new StorageUnavailableError());
    db.markFailedError = new Error('fake database down');

    await expect(upload()).rejects.toBe(failure);

    expect(store.deleteRecordingObject).toHaveBeenCalledTimes(2);
    expect(mocks.logError).toHaveBeenCalledTimes(1);
    expect(mocks.logError).toHaveBeenCalledWith(
      { recordingId: '101', reason: 'storage_upload_failed', objectRemoved: false, rowMarked: false },
      'Recording upload clean-up incomplete',
    );
    const logged = JSON.stringify(mocks.logError.mock.calls);
    for (const value of [KEY, 'tenants/', 'call.wav', SHA, 'fake-recordings-bucket']) {
      expect(logged).not.toContain(value);
    }
  });
});

describe('listOwnRecordings', () => {
  it('lists the uploader\'s own recordings, newest first, with names and statuses', async () => {
    db.listRows = [
      { ...UPLOADED_ROW, category_name: 'Fake Category', product_service_name: 'Fake Product' },
      {
        ...UPLOADED_ROW,
        recording_id: '100',
        upload_status: 'failed',
        recording_status: null,
        uploaded_at: null,
        category_name: 'Fake Category',
        product_service_name: 'Fake Product',
      },
    ];

    const recordings = await listOwnRecordings(CONTEXT);

    expect(paramsOf(LIST_OWN_RECORDINGS_SQL)).toEqual(['org_fake_c10', '4242']);
    expect(recordings).toEqual([
      SUMMARY,
      { ...SUMMARY, recordingId: '100', uploadStatus: 'failed', recordingStatus: null, uploadedAt: null },
    ]);
  });

  it('fails closed on an unexpected row', async () => {
    db.listRows = [{ ...UPLOADED_ROW, upload_status: 'deleted', category_name: 'x', product_service_name: 'y' }];
    await expect(listOwnRecordings(CONTEXT)).rejects.toBeInstanceOf(UnexpectedRecordingRowError);
  });
});
