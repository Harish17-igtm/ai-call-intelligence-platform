/**
 * Unit tests for src/storage/signed-url.service.ts (Day 4, C14). The signing function is a fake,
 * except in the last test, which signs for real: signing is offline, so no request is ever sent.
 * No network, RustFS, database or .env access. All names and values are fabricated.
 */
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { describe, expect, it, vi } from 'vitest';
import { createStorageClient } from '../../src/config/storage.js';
import {
  DEFAULT_PLAYBACK_SECONDS,
  MAX_PLAYBACK_SECONDS,
  type SignFunction,
  createPlaybackUrlSigner,
} from '../../src/storage/signed-url.service.js';
import { StorageKeyRejectedError, StorageUnavailableError } from '../../src/storage/storage-errors.js';

const ORG = 'org_fake_d4';
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const KEY = `tenants/${ORG}/recordings/2026/11/${UUID}.wav`;
const OTHER_KEY = `tenants/org_fake_other/recordings/2026/11/${UUID}.wav`;
const TARGET = { provider: 'rustfs', bucket: 'fake-recordings-bucket' } as const;
const NOW = new Date('2026-11-26T05:00:00.000Z');
const SETTINGS = {
  endpoint: 'http://127.0.0.1:9000',
  region: 'us-east-1',
  bucket: TARGET.bucket,
  forcePathStyle: true,
  credentials: { accessKeyId: 'FAKE-ACCESS-KEY-D4', secretAccessKey: 'FAKE-SECRET-KEY-D4' },
};

const fakeClient = () => createStorageClient(SETTINGS);

describe('createPlaybackUrlSigner', () => {
  it('signs one GET of the stored object, inline, for 300 seconds by default', async () => {
    const sign = vi.fn<SignFunction>().mockResolvedValue('https://fake.example/signed');
    const client = fakeClient();
    const signer = createPlaybackUrlSigner(client, TARGET, sign, () => NOW);

    const link = await signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType: 'audio/wav' });

    expect(link).toEqual({
      url: 'https://fake.example/signed',
      expiresInSeconds: DEFAULT_PLAYBACK_SECONDS,
      expiresAt: new Date('2026-11-26T05:05:00.000Z'),
    });
    expect(DEFAULT_PLAYBACK_SECONDS).toBe(300);
    expect(MAX_PLAYBACK_SECONDS).toBe(900);
    expect(sign).toHaveBeenCalledTimes(1);
    const [usedClient, command, options] = sign.mock.calls[0] ?? [];
    expect(usedClient).toBe(client);
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect((command as GetObjectCommand).input).toEqual({
      Bucket: TARGET.bucket,
      Key: KEY,
      ResponseContentType: 'audio/wav',
      ResponseContentDisposition: 'inline',
    });
    expect(options).toEqual({ expiresIn: 300 });
    client.destroy();
  });

  it('allows a shorter lifetime and exactly 900 seconds', async () => {
    const sign = vi.fn<SignFunction>().mockResolvedValue('https://fake.example/signed');
    const signer = createPlaybackUrlSigner(fakeClient(), TARGET, sign, () => NOW);
    await expect(signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType: 'audio/mp4', expiresInSeconds: 60 })).resolves.toMatchObject({ expiresInSeconds: 60 });
    await expect(signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType: 'audio/mp4', expiresInSeconds: 900 })).resolves.toMatchObject({ expiresInSeconds: 900 });
  });

  it.each([901, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses a lifetime of %s before signing', async (expiresInSeconds) => {
    const sign = vi.fn<SignFunction>();
    const signer = createPlaybackUrlSigner(fakeClient(), TARGET, sign);
    await expect(
      signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType: 'audio/wav', expiresInSeconds }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([OTHER_KEY, 'tenants/', '../escape', ''])('refuses key %j (another organization or malformed) before signing', async (key) => {
    const sign = vi.fn<SignFunction>();
    const signer = createPlaybackUrlSigner(fakeClient(), TARGET, sign);
    await expect(signer.createPlaybackUrl({ organizationId: ORG, key, contentType: 'audio/wav' })).rejects.toBeInstanceOf(
      StorageKeyRejectedError,
    );
    expect(sign).not.toHaveBeenCalled();
  });

  it.each(['text/html', 'application/octet-stream', 'audio/', ''])('refuses content type %j before signing', async (contentType) => {
    const sign = vi.fn<SignFunction>();
    const signer = createPlaybackUrlSigner(fakeClient(), TARGET, sign);
    await expect(signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType })).rejects.toBeInstanceOf(TypeError);
    expect(sign).not.toHaveBeenCalled();
  });

  it('turns a signing failure into a fixed storage error that leaks nothing', async () => {
    const sign = vi.fn<SignFunction>().mockRejectedValue(new Error(`fake failure for ${KEY} at http://127.0.0.1:9000 FAKE-SECRET-KEY-D4`));
    const signer = createPlaybackUrlSigner(fakeClient(), TARGET, sign);

    const failure = await signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType: 'audio/wav' }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(StorageUnavailableError);
    const text = `${String((failure as Error).message)} ${JSON.stringify(failure)}`;
    for (const secretish of [KEY, '127.0.0.1', 'FAKE-SECRET-KEY-D4', TARGET.bucket]) {
      expect(text).not.toContain(secretish);
    }
  });

  it('really signs offline: path-style URL, 300 seconds, a signature, and never the secret key', async () => {
    const client = fakeClient();
    const signer = createPlaybackUrlSigner(client, TARGET, getSignedUrl as SignFunction, () => NOW);

    const link = await signer.createPlaybackUrl({ organizationId: ORG, key: KEY, contentType: 'audio/wav' });

    const url = new URL(link.url);
    expect(url.origin).toBe('http://127.0.0.1:9000');
    expect(url.pathname).toBe(`/${TARGET.bucket}/${KEY}`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get('response-content-disposition')).toBe('inline');
    expect(url.searchParams.get('response-content-type')).toBe('audio/wav');
    expect(link.url).not.toContain('FAKE-SECRET-KEY-D4');
    client.destroy();
  });
});
