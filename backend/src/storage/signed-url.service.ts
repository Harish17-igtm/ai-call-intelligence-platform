/**
 * Time-limited playback links for private recordings (Day 4, C14; SRS section 16 "Time-limited
 * signed access URLs").
 *
 * - A link is created for ONE object, for GET only, in memory and offline (no request is sent to
 *   the object store). The bucket always comes from the configuration.
 * - The key is checked first with assertRecordingKeyOf: only a recording key of the caller's
 *   organization is signed (owner decision on cross-tenant safety).
 * - Lifetime: 300 seconds by default and never more than 900 seconds (owner decision D4-3).
 * - The stored content type is sent back inline (never as a download), and must be audio/*.
 * - A signed link is a short-lived password for that one object: it is never logged and never
 *   put into an error. Failures become the fixed storage errors (s3.service.ts toStorageError).
 * - Only the storage files may import the AWS SDK (tests/unit/storage-import-boundary.test.ts).
 */
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { type StorageTarget, getSigningClient, getStorageTarget } from '../config/storage.js';
import { assertRecordingKeyOf } from './object-key.js';
import { toStorageError } from './s3.service.js';

export const DEFAULT_PLAYBACK_SECONDS = 300;
export const MAX_PLAYBACK_SECONDS = 900;

const AUDIO_CONTENT_TYPE = /^audio\/[a-z0-9.+-]+$/;

export interface PlaybackUrlRequest {
  readonly organizationId: string;
  readonly key: string;
  /** The content type stored with the recording; must be audio/*. */
  readonly contentType: string;
  /** Whole seconds, 1..900. Default 300. */
  readonly expiresInSeconds?: number;
}

export interface PlaybackUrl {
  readonly url: string;
  readonly expiresInSeconds: number;
  readonly expiresAt: Date;
}

export interface PlaybackUrlSigner {
  createPlaybackUrl(request: PlaybackUrlRequest): Promise<PlaybackUrl>;
}

/** The signing function of the SDK; tests pass a fake. */
export type SignFunction = (
  client: S3Client,
  command: GetObjectCommand,
  options: { expiresIn: number },
) => Promise<string>;

export function createPlaybackUrlSigner(
  client: S3Client,
  target: StorageTarget,
  sign: SignFunction = getSignedUrl as SignFunction,
  now: () => Date = () => new Date(),
): PlaybackUrlSigner {
  return {
    async createPlaybackUrl(request: PlaybackUrlRequest): Promise<PlaybackUrl> {
      assertRecordingKeyOf(request.organizationId, request.key);
      const expiresInSeconds = request.expiresInSeconds ?? DEFAULT_PLAYBACK_SECONDS;
      if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > MAX_PLAYBACK_SECONDS) {
        throw new RangeError('The playback link lifetime must be 1 to 900 seconds.');
      }
      if (!AUDIO_CONTENT_TYPE.test(request.contentType)) {
        throw new TypeError('The playback content type must be audio/*.');
      }
      const issuedAt = now();
      let url: string;
      try {
        url = await sign(
          client,
          new GetObjectCommand({
            Bucket: target.bucket,
            Key: request.key,
            ResponseContentType: request.contentType,
            ResponseContentDisposition: 'inline',
          }),
          { expiresIn: expiresInSeconds },
        );
      } catch (error: unknown) {
        throw toStorageError(error);
      }
      return { url, expiresInSeconds, expiresAt: new Date(issuedAt.getTime() + expiresInSeconds * 1000) };
    },
  };
}

let defaultSigner: PlaybackUrlSigner | undefined;

/** The signer for the configured bucket, created on first use. Links are signed for S3_PUBLIC_ENDPOINT when it is set (browser-reachable). */
export function getPlaybackUrlSigner(): PlaybackUrlSigner {
  defaultSigner ??= createPlaybackUrlSigner(getSigningClient(), getStorageTarget());
  return defaultSigner;
}
