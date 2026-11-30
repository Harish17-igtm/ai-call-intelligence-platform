/**
 * Unit tests for src/storage/object-key.ts (Day 3, C9). No network, database or .env access.
 */
import { describe, expect, it } from 'vitest';
import {
  assertRecordingKeyOf,
  generateRecordingKey,
  isKeySafeOrganizationId,
  isRecordingKeyOf,
} from '../../src/storage/object-key.js';
import { StorageKeyRejectedError } from '../../src/storage/storage-errors.js';

const ORG = 'h2h001';
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const NOW = new Date('2026-11-25T18:45:00.000Z');
const KEY = `tenants/${ORG}/recordings/2026/11/${UUID}.wav`;

describe('generateRecordingKey', () => {
  it('builds tenants/{org}/recordings/{yyyy}/{mm}/{uuid}.{ext} from server values only', () => {
    expect(generateRecordingKey(ORG, 'wav', NOW, () => UUID)).toBe(KEY);
    expect(generateRecordingKey('y4_test_org_a', 'mp3', new Date('2027-01-01T00:00:00.000Z'), () => UUID)).toBe(
      `tenants/y4_test_org_a/recordings/2027/01/${UUID}.mp3`,
    );
  });

  it('uses UTC for the year and month', () => {
    // 2026-11-30T20:00Z is already 1 December in India; the key uses the UTC month.
    expect(generateRecordingKey(ORG, 'aac', new Date('2026-11-30T20:00:00.000Z'), () => UUID)).toContain('/2026/11/');
  });

  it('creates a different random key every time', () => {
    const keys = new Set(Array.from({ length: 50 }, () => generateRecordingKey(ORG, 'm4a')));
    expect(keys.size).toBe(50);
    for (const key of keys) {
      expect(isRecordingKeyOf(ORG, key)).toBe(true);
    }
  });

  it.each(['', 'org/../other', 'h2h 001', 'a\\b', '..', 'h2h001/', 'x'.repeat(51), 'org.example'])(
    'refuses organization id %j before building a key',
    (organizationId) => {
      expect(isKeySafeOrganizationId(organizationId)).toBe(false);
      expect(() => generateRecordingKey(organizationId, 'wav', NOW, () => UUID)).toThrow(StorageKeyRejectedError);
    },
  );

  it('refuses a key when the id generator returns something that is not a UUID', () => {
    expect(() => generateRecordingKey(ORG, 'wav', NOW, () => '../../escape')).toThrow(StorageKeyRejectedError);
  });
});

describe('isRecordingKeyOf and assertRecordingKeyOf', () => {
  it('accepts a recording key of the same organization', () => {
    expect(isRecordingKeyOf(ORG, KEY)).toBe(true);
    expect(() => {
      assertRecordingKeyOf(ORG, KEY);
    }).not.toThrow();
  });

  it.each([
    ['another organization', `tenants/y4_test_org_a/recordings/2026/11/${UUID}.wav`],
    ['an organization id that only starts the same', `tenants/h2h0010/recordings/2026/11/${UUID}.wav`],
    ['a leading slash', `/${KEY}`],
    ['a parent folder', `tenants/${ORG}/recordings/../../other/${UUID}.wav`],
    ['a backslash', `tenants\\${ORG}\\recordings\\2026\\11\\${UUID}.wav`],
    ['a URL', `http://127.0.0.1:9000/call-recordings/${KEY}`],
    ['month 13', `tenants/${ORG}/recordings/2026/13/${UUID}.wav`],
    ['an upper-case UUID', `tenants/${ORG}/recordings/2026/11/${UUID.toUpperCase()}.wav`],
    ['an unsupported extension', `tenants/${ORG}/recordings/2026/11/${UUID}.exe`],
    ['a user file name', `tenants/${ORG}/recordings/2026/11/customer call.wav`],
    ['an empty key', ''],
  ])('refuses %s', (_label, key) => {
    expect(isRecordingKeyOf(ORG, key)).toBe(false);
    expect(() => {
      assertRecordingKeyOf(ORG, key);
    }).toThrow(StorageKeyRejectedError);
  });

  it('refuses values that are not strings', () => {
    for (const value of [undefined, null, 42, { key: KEY }]) {
      expect(isRecordingKeyOf(ORG, value)).toBe(false);
    }
  });
});
