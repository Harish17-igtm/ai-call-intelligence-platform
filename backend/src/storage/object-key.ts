/**
 * Object keys for recordings (Day 3, C9; owner decision D3 key layout).
 *
 * Layout: tenants/{organizationId}/recordings/{yyyy}/{mm}/{random UUID}.{extension}
 *
 * - Keys are generated ONLY by the server. The user's file name is never part of a key (the
 *   original name is kept in the database only), so a user cannot choose a path, use "..", a
 *   backslash, a leading slash or a URL.
 * - Every storage operation first checks that the key is a recording key of the caller's
 *   organization (assertRecordingKeyOf), before any network call. A key of another organization
 *   is refused, which is a second protection after Row-Level Security on call_recordings.
 * - Only organization ids made of letters, digits, '_' and '-' can appear in a key. Other ids
 *   are refused (no current organization id is affected: h2h001 and the Y4 test ids qualify).
 */
import { randomUUID } from 'node:crypto';
import type { AudioExtension } from './audio-format.js';
import { StorageKeyRejectedError } from './storage-errors.js';

/** Organization ids that may appear inside an object key. */
const KEY_SAFE_ORGANIZATION_ID = /^[A-Za-z0-9_-]{1,50}$/;

/** A complete recording key; group 1 is the organization id. */
const RECORDING_KEY =
  /^tenants\/([A-Za-z0-9_-]{1,50})\/recordings\/[0-9]{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:mp3|wav|m4a|aac)$/;

export function isKeySafeOrganizationId(organizationId: unknown): organizationId is string {
  return typeof organizationId === 'string' && KEY_SAFE_ORGANIZATION_ID.test(organizationId);
}

/**
 * A new, unique key for a recording of `organizationId`. Year and month are taken from `now`
 * in UTC. Throws StorageKeyRejectedError for an organization id that cannot be used in a key.
 */
export function generateRecordingKey(
  organizationId: string,
  extension: AudioExtension,
  now: Date = new Date(),
  newId: () => string = randomUUID,
): string {
  if (!isKeySafeOrganizationId(organizationId)) {
    throw new StorageKeyRejectedError();
  }
  const year = String(now.getUTCFullYear()).padStart(4, '0');
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const key = `tenants/${organizationId}/recordings/${year}/${month}/${newId()}.${extension}`;
  if (!isRecordingKeyOf(organizationId, key)) {
    throw new StorageKeyRejectedError();
  }
  return key;
}

/** True when `key` is a well-formed recording key belonging to `organizationId`. */
export function isRecordingKeyOf(organizationId: string, key: unknown): boolean {
  if (!isKeySafeOrganizationId(organizationId) || typeof key !== 'string') {
    return false;
  }
  const match = RECORDING_KEY.exec(key);
  return match !== null && match[1] === organizationId;
}

/** Throws StorageKeyRejectedError unless `key` is a recording key of `organizationId`. */
export function assertRecordingKeyOf(organizationId: string, key: unknown): asserts key is string {
  if (!isRecordingKeyOf(organizationId, key)) {
    throw new StorageKeyRejectedError();
  }
}
