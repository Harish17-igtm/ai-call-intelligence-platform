/**
 * Unit tests for src/storage/s3.service.ts (Day 3, C9).
 *
 * The S3 client is a fake that records each command; no network, RustFS, database or .env access.
 * The uploaded body is a synthetic WAV from memory. All names and values are fabricated.
 */
import { Readable } from 'node:stream';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type StorageCommandSender,
  createRecordingStore,
  storageDiagnosticOf,
  toStorageError,
} from '../../src/storage/s3.service.js';
import {
  StorageAccessDeniedError,
  StorageIntegrityError,
  StorageKeyRejectedError,
  StorageUnavailableError,
} from '../../src/storage/storage-errors.js';
import { syntheticWav } from '../helpers/synthetic-audio.js';

const ORG = 'org_fake_c9';
const OTHER_ORG = 'org_fake_other';
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const KEY = `tenants/${ORG}/recordings/2026/11/${UUID}.wav`;
const OTHER_KEY = `tenants/${OTHER_ORG}/recordings/2026/11/${UUID}.wav`;
const TARGET = { provider: 'rustfs', bucket: 'fake-recordings-bucket' } as const;
const WAV = syntheticWav({ seconds: 0.25 });

/** An SDK-style error: a name, optional HTTP status in $metadata, optional system code. */
const sdkError = (name: string, httpStatusCode?: number, code?: string): Error => {
  const error = new Error(`fake ${name} at http://127.0.0.1:9000/${TARGET.bucket}/${KEY} RequestId=FAKE123`);
  error.name = name;
  Object.assign(error, { $metadata: { httpStatusCode, requestId: 'FAKE123' } });
  if (code !== undefined) {
    Object.assign(error, { code });
  }
  return error;
};

let send: ReturnType<typeof vi.fn>;
let opened: Readable[];

const store = () =>
  createRecordingStore({ send } as unknown as StorageCommandSender, TARGET, () => {
    const body = Readable.from([WAV]);
    opened.push(body);
    return body;
  });

const putInput = (overrides: Record<string, unknown> = {}) => ({
  organizationId: ORG,
  key: KEY,
  filePath: '/fake/temp/recording.upload',
  sizeBytes: WAV.length,
  contentType: 'audio/wav',
  ...overrides,
});

beforeEach(() => {
  send = vi.fn();
  opened = [];
});

describe('putRecordingObject', () => {
  it('sends one PutObject to the configured bucket with the size and server-chosen type, then releases the file', async () => {
    send.mockResolvedValue({});

    const stored = await store().putRecordingObject(putInput());

    expect(stored).toEqual({ provider: 'rustfs', bucket: TARGET.bucket, key: KEY, sizeBytes: WAV.length });
    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0]?.[0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: TARGET.bucket,
      Key: KEY,
      ContentLength: WAV.length,
      ContentType: 'audio/wav',
    });
    expect(command.input.Body).toBe(opened[0]);
    expect(opened[0]?.destroyed).toBe(true);
  });

  it('refuses another organization\'s key before any request is sent', async () => {
    await expect(store().putRecordingObject(putInput({ key: OTHER_KEY }))).rejects.toBeInstanceOf(StorageKeyRejectedError);
    expect(send).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it.each([
    ['size 0', { sizeBytes: 0 }],
    ['a negative size', { sizeBytes: -1 }],
    ['a size above 100 MiB', { sizeBytes: 104_857_601 }],
    ['a fractional size', { sizeBytes: 1.5 }],
    ['a non-audio content type', { contentType: 'text/plain' }],
  ])('refuses %s before any request is sent', async (_label, overrides) => {
    await expect(store().putRecordingObject(putInput(overrides))).rejects.toBeInstanceOf(StorageIntegrityError);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['AccessDenied', sdkError('AccessDenied', 403), StorageAccessDeniedError],
    ['InvalidAccessKeyId', sdkError('InvalidAccessKeyId', 403), StorageAccessDeniedError],
    ['an HTTP 500', sdkError('InternalError', 500), StorageUnavailableError],
    ['a refused connection', sdkError('Error', undefined, 'ECONNREFUSED'), StorageUnavailableError],
    ['a timeout', sdkError('TimeoutError', undefined, 'ETIMEDOUT'), StorageUnavailableError],
    ['a missing bucket', sdkError('NoSuchBucket', 404), StorageUnavailableError],
  ])('maps %s to a fixed storage error and still releases the file', async (_label, error, expected) => {
    send.mockRejectedValue(error);

    const failure = await store().putRecordingObject(putInput()).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(expected);
    expect(opened[0]?.destroyed).toBe(true);
    // The fixed message never contains the endpoint, bucket, key or request id.
    const text = `${String((failure as Error).message)} ${JSON.stringify(failure)}`;
    for (const secretish of ['127.0.0.1', TARGET.bucket, KEY, 'FAKE123']) {
      expect(text).not.toContain(secretish);
    }
  });
});

describe('headRecordingObject', () => {
  it('returns the stored size and type', async () => {
    send.mockResolvedValue({ ContentLength: WAV.length, ContentType: 'audio/wav' });

    await expect(store().headRecordingObject(ORG, KEY)).resolves.toEqual({ sizeBytes: WAV.length, contentType: 'audio/wav' });
    const command = send.mock.calls[0]?.[0] as HeadObjectCommand;
    expect(command).toBeInstanceOf(HeadObjectCommand);
    expect(command.input).toEqual({ Bucket: TARGET.bucket, Key: KEY });
  });

  it('returns null for a missing object', async () => {
    send.mockRejectedValue(sdkError('NotFound', 404));
    await expect(store().headRecordingObject(ORG, KEY)).resolves.toBeNull();
  });

  it('treats a missing bucket as unavailable, not as a missing object', async () => {
    send.mockRejectedValue(sdkError('NoSuchBucket', 404));
    await expect(store().headRecordingObject(ORG, KEY)).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it('refuses an answer without a valid size', async () => {
    send.mockResolvedValue({ ContentType: 'audio/wav' });
    await expect(store().headRecordingObject(ORG, KEY)).rejects.toBeInstanceOf(StorageIntegrityError);
  });

  it('refuses another organization\'s key before any request is sent', async () => {
    await expect(store().headRecordingObject(ORG, OTHER_KEY)).rejects.toBeInstanceOf(StorageKeyRejectedError);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('deleteRecordingObject', () => {
  it('deletes exactly one key in the configured bucket', async () => {
    send.mockResolvedValue({});

    await store().deleteRecordingObject(ORG, KEY);

    expect(send).toHaveBeenCalledTimes(1);
    const command = send.mock.calls[0]?.[0] as DeleteObjectCommand;
    expect(command).toBeInstanceOf(DeleteObjectCommand);
    expect(command.input).toEqual({ Bucket: TARGET.bucket, Key: KEY });
  });

  it('succeeds when the object is already gone', async () => {
    send.mockRejectedValue(sdkError('NoSuchKey', 404));
    await expect(store().deleteRecordingObject(ORG, KEY)).resolves.toBeUndefined();
  });

  it('reports an unavailable store', async () => {
    send.mockRejectedValue(sdkError('ServiceUnavailable', 503));
    await expect(store().deleteRecordingObject(ORG, KEY)).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it.each([OTHER_KEY, 'tenants/', '../escape', ''])('refuses key %j before any request is sent', async (key) => {
    await expect(store().deleteRecordingObject(ORG, key)).rejects.toBeInstanceOf(StorageKeyRejectedError);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('storageDiagnosticOf and toStorageError', () => {
  it('keeps only the SDK error name, the HTTP status and a system error code', () => {
    expect(storageDiagnosticOf(sdkError('AccessDenied', 403))).toEqual({ sdkErrorName: 'AccessDenied', httpStatus: 403 });
    expect(storageDiagnosticOf(sdkError('Error', undefined, 'ECONNREFUSED'))).toEqual({
      sdkErrorName: 'Error',
      systemCode: 'ECONNREFUSED',
    });
  });

  it('drops unsafe names, codes and statuses', () => {
    const odd = sdkError('Bad name with spaces', 999, 'not a code');
    expect(storageDiagnosticOf(odd)).toEqual({});
    expect(storageDiagnosticOf('a string')).toEqual({});
    expect(storageDiagnosticOf(null)).toEqual({});
  });

  it('passes storage errors through unchanged', () => {
    const original = new StorageIntegrityError();
    expect(toStorageError(original)).toBe(original);
  });
});
