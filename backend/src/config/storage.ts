/**
 * Object storage connection (Day 3, C9).
 *
 * One S3 client, created lazily on first use from the validated settings (getEnvironment()
 * .storage, src/config/environment.ts). Nothing is created or contacted at import time.
 *
 * - Local development: RustFS. S3_ENDPOINT is set, path-style addressing is used, and the
 *   access key pair comes from the backend environment.
 * - Later: AWS S3. No endpoint; without a key pair the AWS default credential chain (for example
 *   an IAM role limited to the bucket) is used.
 * - Provider name stored with each recording: 'rustfs' when a custom endpoint is configured,
 *   otherwise 'aws_s3' (call_recordings.storage_provider, migration 006).
 * - No automatic retries (maxAttempts 1): an upload body is a file stream that cannot be sent a
 *   second time. Failed uploads are reported to the user, who can upload again.
 * - Checksums only when an operation requires them: RustFS is a beta release and is not known to
 *   support the SDK's default extra checksums (streamed "aws-chunked" bodies with trailers).
 *   Integrity is checked instead by comparing the stored size after each upload, and the SHA-256
 *   of every recording is kept in the database.
 * - Timeouts: 5 s to connect; 30 s without any data on the connection.
 */
import { S3Client } from '@aws-sdk/client-s3';
import { type Environment, getEnvironment } from './environment.js';

export type StorageProvider = 'rustfs' | 'aws_s3';

/** Where recordings are stored. The bucket always comes from configuration, never from a request. */
export interface StorageTarget {
  readonly provider: StorageProvider;
  readonly bucket: string;
}

export type StorageSettings = Environment['storage'];

export const STORAGE_CONNECTION_TIMEOUT_MS = 5_000;
export const STORAGE_SOCKET_TIMEOUT_MS = 30_000;

let storageClient: S3Client | undefined;

export function storageTargetFrom(settings: StorageSettings): StorageTarget {
  return { provider: settings.endpoint === null ? 'aws_s3' : 'rustfs', bucket: settings.bucket };
}

/** Builds a client for the given settings. Used by getStorageClient() and by tests. */
export function createStorageClient(settings: StorageSettings): S3Client {
  return new S3Client({
    region: settings.region,
    ...(settings.endpoint === null ? {} : { endpoint: settings.endpoint }),
    forcePathStyle: settings.forcePathStyle,
    ...(settings.credentials === null ? {} : { credentials: settings.credentials }),
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: {
      connectionTimeout: STORAGE_CONNECTION_TIMEOUT_MS,
      requestTimeout: STORAGE_SOCKET_TIMEOUT_MS,
    },
  });
}

/** The configured storage target (provider and bucket). Reads the validated settings. */
export function getStorageTarget(): StorageTarget {
  return storageTargetFrom(getEnvironment().storage);
}

/** The shared client, created on first use. */
export function getStorageClient(): S3Client {
  storageClient ??= createStorageClient(getEnvironment().storage);
  return storageClient;
}

/**
 * A client used ONLY to sign playback links (signing is offline: no request is sent). When S3_PUBLIC_ENDPOINT is set, links are signed for
 * that browser-reachable address instead of the address the API itself uses (S3_ENDPOINT, for example a Docker container name).
 * Without S3_PUBLIC_ENDPOINT this is exactly the normal client settings.
 */
export function createSigningClient(settings: StorageSettings): S3Client {
  const publicEndpoint = settings.publicEndpoint ?? null;
  return createStorageClient(publicEndpoint === null ? settings : { ...settings, endpoint: publicEndpoint });
}

let signingClient: S3Client | undefined;
/** The shared signing client, created on first use. */
export function getSigningClient(): S3Client {
  signingClient ??= createSigningClient(getEnvironment().storage);
  return signingClient;
}
