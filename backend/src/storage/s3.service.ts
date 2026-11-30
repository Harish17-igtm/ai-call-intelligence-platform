/**
 * Private recording storage (Day 3, C9): the only module that sends requests to the object store.
 *
 * Operations: store one recording file, read one object's size and type, delete one object.
 * (Reading recordings back and time-limited signed URLs come with playback: owner decision D3-7.)
 *
 * Rules:
 * - Every operation first checks that the key is a recording key of the caller's organization
 *   (assertRecordingKeyOf), BEFORE any network call. A key of another organization is refused.
 * - The bucket always comes from the configuration (StorageTarget), never from a caller.
 * - SDK errors are converted to the fixed storage errors (storage-errors.ts). The SDK error itself
 *   (endpoint, request ids, headers) is never passed on; only safe diagnostic values are kept.
 * - No database access and no logging here: callers decide what to record.
 * - Delete removes ONE key. There is no bulk or prefix delete.
 */
import { createReadStream } from 'node:fs';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { type StorageTarget, getStorageClient, getStorageTarget } from '../config/storage.js';
import { MAX_RECORDING_BYTES } from './audio-format.js';
import { assertRecordingKeyOf } from './object-key.js';
import {
  type StorageDiagnostic,
  StorageAccessDeniedError,
  StorageError,
  StorageIntegrityError,
  StorageUnavailableError,
} from './storage-errors.js';

/** The part of the S3 client this module uses. Tests pass a fake. */
export type StorageCommandSender = Pick<S3Client, 'send'>;

export interface PutRecordingObjectInput {
  readonly organizationId: string;
  readonly key: string;
  /** Path of the received file on this server (a private temporary file). */
  readonly filePath: string;
  readonly sizeBytes: number;
  /** Chosen by the server from the verified format (AUDIO_MIME_TYPES). */
  readonly contentType: string;
}

export interface StoredRecordingObject {
  readonly provider: StorageTarget['provider'];
  readonly bucket: string;
  readonly key: string;
  readonly sizeBytes: number;
}

export interface RecordingObjectInfo {
  readonly sizeBytes: number;
  readonly contentType: string | null;
}

export interface RecordingStore {
  readonly target: StorageTarget;
  putRecordingObject(input: PutRecordingObjectInput): Promise<StoredRecordingObject>;
  /** The object's size and type, or null when it does not exist. */
  headRecordingObject(organizationId: string, key: string): Promise<RecordingObjectInfo | null>;
  /** Deletes one object. Deleting an object that does not exist succeeds. */
  deleteRecordingObject(organizationId: string, key: string): Promise<void>;
}

const SAFE_SDK_ERROR_NAME = /^[A-Za-z0-9_]{1,64}$/;
const SYSTEM_ERROR_CODE = /^E[A-Z0-9_]{1,40}$/;
const AUDIO_CONTENT_TYPE = /^audio\/[a-z0-9.+-]+$/;

/** SDK error names that mean the credentials or the request were refused. */
const ACCESS_DENIED_NAMES: ReadonlySet<string> = new Set([
  'AccessDenied',
  'AllAccessDisabled',
  'ExpiredToken',
  'InvalidAccessKeyId',
  'InvalidToken',
  'SignatureDoesNotMatch',
]);

const httpStatusOf = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) {
    return undefined;
  }
  const metadata: unknown = error.$metadata;
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) {
    return undefined;
  }
  const status = metadata.httpStatusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
};

/** Only values that are safe to log: SDK error name, HTTP status and system error code. */
export function storageDiagnosticOf(error: unknown): StorageDiagnostic {
  const sdkErrorName = error instanceof Error && SAFE_SDK_ERROR_NAME.test(error.name) ? error.name : undefined;
  const httpStatus = httpStatusOf(error);
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  const systemCode = typeof code === 'string' && SYSTEM_ERROR_CODE.test(code) ? code : undefined;
  return {
    ...(sdkErrorName === undefined ? {} : { sdkErrorName }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(systemCode === undefined ? {} : { systemCode }),
  };
}

/** Converts anything thrown by the SDK into a fixed storage error. */
export function toStorageError(error: unknown): StorageError {
  if (error instanceof StorageError) {
    return error;
  }
  const diagnostic = storageDiagnosticOf(error);
  if (
    diagnostic.httpStatus === 401 ||
    diagnostic.httpStatus === 403 ||
    (diagnostic.sdkErrorName !== undefined && ACCESS_DENIED_NAMES.has(diagnostic.sdkErrorName))
  ) {
    return new StorageAccessDeniedError(diagnostic);
  }
  return new StorageUnavailableError(diagnostic);
}

/** A missing object. A missing bucket is NOT treated as "not found" (it is a configuration problem). */
const isObjectNotFound = (error: unknown): boolean => {
  const { sdkErrorName, httpStatus } = storageDiagnosticOf(error);
  if (sdkErrorName === 'NoSuchBucket') {
    return false;
  }
  return httpStatus === 404 || sdkErrorName === 'NotFound' || sdkErrorName === 'NoSuchKey';
};

export function createRecordingStore(
  client: StorageCommandSender,
  target: StorageTarget,
  openFile: (path: string) => Readable = (path) => createReadStream(path),
): RecordingStore {
  return {
    target,

    async putRecordingObject(input: PutRecordingObjectInput): Promise<StoredRecordingObject> {
      assertRecordingKeyOf(input.organizationId, input.key);
      if (
        !Number.isSafeInteger(input.sizeBytes) ||
        input.sizeBytes <= 0 ||
        input.sizeBytes > MAX_RECORDING_BYTES ||
        !AUDIO_CONTENT_TYPE.test(input.contentType)
      ) {
        throw new StorageIntegrityError();
      }
      const body = openFile(input.filePath);
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: target.bucket,
            Key: input.key,
            Body: body,
            ContentLength: input.sizeBytes,
            ContentType: input.contentType,
          }),
        );
      } catch (error: unknown) {
        throw toStorageError(error);
      } finally {
        // Always release the file handle, so the temporary file can be deleted (Windows).
        body.destroy();
      }
      return { provider: target.provider, bucket: target.bucket, key: input.key, sizeBytes: input.sizeBytes };
    },

    async headRecordingObject(organizationId: string, key: string): Promise<RecordingObjectInfo | null> {
      assertRecordingKeyOf(organizationId, key);
      let sizeBytes: unknown;
      let contentType: unknown;
      try {
        const output = await client.send(new HeadObjectCommand({ Bucket: target.bucket, Key: key }));
        sizeBytes = output.ContentLength;
        contentType = output.ContentType;
      } catch (error: unknown) {
        if (isObjectNotFound(error)) {
          return null;
        }
        throw toStorageError(error);
      }
      if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
        throw new StorageIntegrityError();
      }
      return { sizeBytes, contentType: typeof contentType === 'string' ? contentType : null };
    },

    async deleteRecordingObject(organizationId: string, key: string): Promise<void> {
      assertRecordingKeyOf(organizationId, key);
      try {
        await client.send(new DeleteObjectCommand({ Bucket: target.bucket, Key: key }));
      } catch (error: unknown) {
        if (isObjectNotFound(error)) {
          return;
        }
        throw toStorageError(error);
      }
    },
  };
}

let defaultStore: RecordingStore | undefined;

/** The store for the configured bucket, created on first use. */
export function getRecordingStore(): RecordingStore {
  defaultStore ??= createRecordingStore(getStorageClient(), getStorageTarget());
  return defaultStore;
}
