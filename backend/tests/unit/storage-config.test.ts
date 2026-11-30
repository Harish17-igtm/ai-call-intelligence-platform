/**
 * Unit tests for src/config/storage.ts (Day 3, C9).
 *
 * Builds clients from fabricated settings and reads their resolved configuration. No request is
 * ever sent: no network, RustFS, database or .env access.
 */
import { describe, expect, it } from 'vitest';
import {
  STORAGE_CONNECTION_TIMEOUT_MS,
  STORAGE_SOCKET_TIMEOUT_MS,
  createSigningClient,
  createStorageClient,
  storageTargetFrom,
} from '../../src/config/storage.js';

const RUSTFS = {
  endpoint: 'http://127.0.0.1:9000',
  region: 'us-east-1',
  bucket: 'fake-recordings-bucket',
  forcePathStyle: true,
  credentials: { accessKeyId: 'FAKE-ACCESS-KEY-C9', secretAccessKey: 'FAKE-SECRET-KEY-C9' },
};

const AWS = { endpoint: null, region: 'ap-south-1', bucket: 'fake-aws-bucket', forcePathStyle: false, credentials: null };

describe('storageTargetFrom', () => {
  it('names the provider from the settings: a custom endpoint is RustFS, no endpoint is AWS S3', () => {
    expect(storageTargetFrom(RUSTFS)).toEqual({ provider: 'rustfs', bucket: 'fake-recordings-bucket' });
    expect(storageTargetFrom(AWS)).toEqual({ provider: 'aws_s3', bucket: 'fake-aws-bucket' });
  });
});

describe('createStorageClient', () => {
  it('configures RustFS: endpoint, path-style addressing, keys, one attempt, checksums only when required', async () => {
    const client = createStorageClient(RUSTFS);
    try {
      expect(client.config.forcePathStyle).toBe(true);
      expect(await client.config.region()).toBe('us-east-1');
      expect(await client.config.maxAttempts()).toBe(1);
      expect(await client.config.requestChecksumCalculation()).toBe('WHEN_REQUIRED');
      expect(await client.config.responseChecksumValidation()).toBe('WHEN_REQUIRED');
      const endpoint = await client.config.endpoint?.();
      expect(endpoint).toMatchObject({ protocol: 'http:', hostname: '127.0.0.1', port: 9000 });
      const credentials = await client.config.credentials();
      expect(credentials).toMatchObject({ accessKeyId: 'FAKE-ACCESS-KEY-C9', secretAccessKey: 'FAKE-SECRET-KEY-C9' });
    } finally {
      client.destroy();
    }
  });

  it('uses no custom endpoint and no path-style addressing for AWS S3', async () => {
    const client = createStorageClient(AWS);
    try {
      expect(client.config.forcePathStyle).toBe(false);
      expect(await client.config.region()).toBe('ap-south-1');
      expect(client.config.endpoint).toBeUndefined();
    } finally {
      client.destroy();
    }
  });

  it('uses short connection and idle timeouts', () => {
    expect(STORAGE_CONNECTION_TIMEOUT_MS).toBe(5_000);
    expect(STORAGE_SOCKET_TIMEOUT_MS).toBe(30_000);
  });
});

describe('createSigningClient (S3_PUBLIC_ENDPOINT)', () => {
  it('signs for the browser-reachable address when S3_PUBLIC_ENDPOINT is set, and keeps path-style, keys and region', async () => {
    const client = createSigningClient({ ...RUSTFS, endpoint: 'http://fake-rustfs:9000', publicEndpoint: 'http://127.0.0.1:9100' });
    try {
      expect(await client.config.endpoint?.()).toMatchObject({ protocol: 'http:', hostname: '127.0.0.1', port: 9100 });
      expect(client.config.forcePathStyle).toBe(true);
      expect(await client.config.credentials()).toMatchObject({ accessKeyId: 'FAKE-ACCESS-KEY-C9' });
    } finally {
      client.destroy();
    }
  });

  it('is exactly the normal client settings when S3_PUBLIC_ENDPOINT is unset or null', async () => {
    for (const settings of [RUSTFS, { ...RUSTFS, publicEndpoint: null }]) {
      const client = createSigningClient(settings);
      try {
        expect(await client.config.endpoint?.()).toMatchObject({ hostname: '127.0.0.1', port: 9000 });
      } finally {
        client.destroy();
      }
    }
  });

  it('a link signed with the public client points at the public address, not at the internal one', async () => {
    const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    const client = createSigningClient({ ...RUSTFS, endpoint: 'http://fake-rustfs:9000', publicEndpoint: 'http://127.0.0.1:9100' });
    try {
      const url = new URL(await getSignedUrl(client, new GetObjectCommand({ Bucket: 'fake-recordings-bucket', Key: 'tenants/o/recordings/a.wav' }), { expiresIn: 60 }));
      expect(url.host).toBe('127.0.0.1:9100');
      expect(url.pathname.startsWith('/fake-recordings-bucket/')).toBe(true);
      expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
    } finally {
      client.destroy();
    }
  });
});
