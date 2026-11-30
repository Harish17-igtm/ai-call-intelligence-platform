/**
 * Unit tests for src/modules/recordings/recordings.validation.ts (Day 3, C10).
 * Only synthetic, in-memory audio is used. No network, database or .env access.
 */
import { describe, expect, it } from 'vitest';
import {
  CONSENT_VERSION,
  calendarDateIn,
  checkRecordingFields,
  checkRecordingFile,
} from '../../src/modules/recordings/recordings.validation.js';
import { SIGNATURE_BYTES } from '../../src/storage/audio-format.js';
import { syntheticMp3, syntheticWav, textBytes } from '../helpers/synthetic-audio.js';

/** 20:00 UTC on 25 November is already 26 November (01:30) in India. */
const NOW = new Date('2026-11-25T20:00:00.000Z');

const VALID = {
  recordingDate: '2026-11-24',
  categoryId: '7',
  productServiceId: '9',
  consentAccepted: 'true',
};

describe('calendarDateIn', () => {
  it('gives the calendar date in the requested time zone', () => {
    expect(calendarDateIn('Asia/Kolkata', NOW)).toBe('2026-11-26');
    expect(calendarDateIn('UTC', NOW)).toBe('2026-11-25');
  });

  it('uses the consent version v1 (owner decision D3-3)', () => {
    expect(CONSENT_VERSION).toBe('v1');
  });
});

describe('checkRecordingFields', () => {
  it('accepts the required fields; optional texts become null', () => {
    expect(checkRecordingFields(VALID, NOW)).toEqual({
      ok: true,
      value: { recordingDate: '2026-11-24', categoryId: '7', productServiceId: '9', customerReference: null, callOutcome: null },
    });
  });

  it('trims the optional texts and treats blank ones as empty', () => {
    const result = checkRecordingFields({ ...VALID, customerReference: '  C-418 ', callOutcome: '   ' }, NOW);
    expect(result).toMatchObject({ ok: true, value: { customerReference: 'C-418', callOutcome: null } });
  });

  it('accepts today in India even when it is still yesterday in UTC', () => {
    expect(checkRecordingFields({ ...VALID, recordingDate: '2026-11-26' }, NOW).ok).toBe(true);
  });

  it('refuses a call date in the future', () => {
    expect(checkRecordingFields({ ...VALID, recordingDate: '2026-11-27' }, NOW)).toEqual({ ok: false, problem: 'future_date' });
  });

  it.each([undefined, 'false', 'TRUE', 'on', '1', ''])('refuses consentAccepted %j', (value) => {
    const fields: Record<string, string> = { ...VALID };
    if (value === undefined) {
      delete fields['consentAccepted'];
    } else {
      fields['consentAccepted'] = value;
    }
    expect(checkRecordingFields(fields, NOW)).toEqual({ ok: false, problem: 'consent_missing' });
  });

  it.each([
    ['an impossible date', { recordingDate: '2026-02-30' }],
    ['month 13', { recordingDate: '2026-13-01' }],
    ['a day-first date', { recordingDate: '24-11-2026' }],
    ['an empty date', { recordingDate: '' }],
    ['a date before 2000', { recordingDate: '1999-12-31' }],
    ['category 0', { categoryId: '0' }],
    ['a category with a leading zero', { categoryId: '07' }],
    ['a negative product', { productServiceId: '-9' }],
    ['a product that is not a number', { productServiceId: 'abc' }],
    ['a product with 19 digits', { productServiceId: '1234567890123456789' }],
    ['a customer reference of 151 characters', { customerReference: 'x'.repeat(151) }],
    ['a call outcome of 101 characters', { callOutcome: 'x'.repeat(101) }],
    ['a control character', { customerReference: 'C-418\u0007' }],
    ['an unknown field', { organizationId: 'other_org' }],
    ['an unknown field named __proto__', { ['__proto__']: 'x' }],
  ])('refuses %s', (_label, change) => {
    const fields = Object.assign(Object.create(null) as Record<string, string>, VALID);
    for (const [name, value] of Object.entries(change)) {
      Object.defineProperty(fields, name, { value, enumerable: true, configurable: true, writable: true });
    }
    expect(checkRecordingFields(fields, NOW)).toEqual({ ok: false, problem: 'invalid_fields' });
  });

  it('refuses a missing category or product', () => {
    const withoutCategory: Record<string, string> = { ...VALID };
    delete withoutCategory['categoryId'];
    expect(checkRecordingFields(withoutCategory, NOW)).toEqual({ ok: false, problem: 'invalid_fields' });
  });
});

describe('checkRecordingFile', () => {
  const file = (originalFilename: string, bytes: Buffer) => ({
    path: '/tmp/fake/recording.upload',
    originalFilename,
    sizeBytes: bytes.length,
    sha256: 'a'.repeat(64),
    head: bytes.subarray(0, SIGNATURE_BYTES),
  });

  it('accepts a synthetic WAV and sets the type from the format, not from the browser', () => {
    const wav = syntheticWav();
    expect(checkRecordingFile(file('  Call 25-11.WAV ', wav))).toEqual({
      ok: true,
      value: {
        path: '/tmp/fake/recording.upload',
        originalFilename: 'Call 25-11.WAV',
        extension: 'wav',
        mimeType: 'audio/wav',
        sizeBytes: wav.length,
        sha256: 'a'.repeat(64),
      },
    });
  });

  it('accepts a synthetic MP3 as audio/mpeg', () => {
    expect(checkRecordingFile(file('call.mp3', syntheticMp3({ id3: true })))).toMatchObject({
      ok: true,
      value: { extension: 'mp3', mimeType: 'audio/mpeg' },
    });
  });

  it('reports a missing file', () => {
    expect(checkRecordingFile(null)).toEqual({ ok: false, problem: 'file_missing' });
  });

  it.each([
    ['an empty name', '   '],
    ['a name of 256 characters', `${'x'.repeat(252)}.wav`],
    ['a control character', 'call\u0000.wav'],
  ])('refuses %s', (_label, name) => {
    expect(checkRecordingFile(file(name, syntheticWav()))).toEqual({ ok: false, problem: 'invalid_filename' });
  });

  it.each(['call.mp3.exe', 'call.flac', 'call', 'call.txt'])('refuses the extension of %s', (name) => {
    expect(checkRecordingFile(file(name, syntheticWav()))).toEqual({ ok: false, problem: 'unsupported_format' });
  });

  it('refuses an empty file', () => {
    expect(checkRecordingFile(file('call.wav', Buffer.alloc(0)))).toEqual({ ok: false, problem: 'empty_file' });
  });

  it('refuses a text file renamed to .mp3 and a WAV renamed to .mp3', () => {
    expect(checkRecordingFile(file('call.mp3', textBytes()))).toEqual({ ok: false, problem: 'signature_mismatch' });
    expect(checkRecordingFile(file('call.mp3', syntheticWav()))).toEqual({ ok: false, problem: 'signature_mismatch' });
  });
});
