/**
 * Unit tests for the shared tenant identifier rules (src/common/tenant-identifiers.ts, G7).
 *
 * These rules are used by the transaction helper, the token service and the account lookup's
 * result validation. They are pure functions: no database, network or environment access.
 */
import { describe, expect, it } from 'vitest';
import {
  ORGANIZATION_ID_MAX_LENGTH,
  isValidOrganizationId,
  isValidUserId,
} from '../../src/common/tenant-identifiers.js';

describe('G7: organization ids', () => {
  it.each<[string, string]>([
    ['an empty string', ''],
    ['51 UTF-16 code units', 'O'.repeat(51)],
    ['a leading space', ' FAKE_ORG'],
    ['a trailing space', 'FAKE_ORG '],
    ['a leading TAB', '\tFAKE_ORG'],
    ['a trailing LF', 'FAKE_ORG\n'],
    ['NUL', 'FAKE\u0000ORG'],
    ['TAB in the middle', 'FAKE\tORG'],
    ['LF in the middle', 'FAKE\nORG'],
    ['CR in the middle', 'FAKE\rORG'],
    ['DEL', 'FAKE\u007FORG'],
    ['NEL (U+0085)', 'FAKE\u0085ORG'],
    ['U+009F', 'FAKE\u009FORG'],
    ['U+0001 at the start', '\u0001FAKE_ORG'],
    ['U+001F at the end', 'FAKE_ORG\u001F'],
    ['NUL at the end', 'FAKE_ORG\u0000'],
    ['an unpaired high surrogate', 'FAKE\uD800ORG'],
    ['an unpaired low surrogate', 'FAKE\uDC00ORG'],
    ['a high surrogate at the end', 'FAKE_ORG\uD83D'],
    ['a reversed surrogate pair', 'FAKE\uDE00\uD83DORG'],
  ])('rejects %s', (_label, value) => {
    expect(isValidOrganizationId(value)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['a number', 42],
    ['null', null],
    ['undefined', undefined],
    ['an object', { id: 'FAKE_ORG' }],
    ['an array', ['FAKE_ORG']],
    ['a boolean', true],
  ])('rejects %s', (_label, value) => {
    expect(isValidOrganizationId(value)).toBe(false);
  });

  it.each<[string, string]>([
    ['50 ASCII characters', 'O'.repeat(50)],
    ['an existing test id', 'TEST_ORG_FAKE_01'],
    ['an existing fake id', 'FAKE_ORG_A'],
    ['an M1 scratch-style id', 'M1_ORG_A'],
    ['a single character', 'A'],
    ['non-ASCII letters', 'ÖRG_Ünïcödé_東京_Ωμέγα'],
    ['an inner space', 'FAKE ORG'],
    ['a valid surrogate pair (emoji)', 'FAKE_ORG_\u{1F600}'],
    ['25 emoji, exactly 50 UTF-16 code units', '\u{1F600}'.repeat(25)],
  ])('accepts %s', (_label, value) => {
    expect(isValidOrganizationId(value)).toBe(true);
  });

  it('counts the 50-character limit in UTF-16 code units', () => {
    expect(ORGANIZATION_ID_MAX_LENGTH).toBe(50);
    expect('\u{1F600}'.repeat(26)).toHaveLength(52);
    expect(isValidOrganizationId('\u{1F600}'.repeat(26))).toBe(false);
  });

  it('does not normalize: composed and decomposed forms are both accepted and stay different values', () => {
    const composed = 'ÖRG';
    const decomposed = 'ÖRG';
    expect(isValidOrganizationId(composed)).toBe(true);
    expect(isValidOrganizationId(decomposed)).toBe(true);
    expect(composed).not.toBe(decomposed);
  });
});

describe('G7: user ids (unchanged positive BIGINT rule)', () => {
  it.each(['1', '4242', '9223372036854775807'])('accepts %j', (value) => {
    expect(isValidUserId(value)).toBe(true);
  });

  it.each([
    '',
    '0',
    '-1',
    '-0',
    '01',
    '+1',
    '1.5',
    '1e3',
    ' 1',
    '1 ',
    '0x1F',
    '١٢٣',
    '12a',
    '9223372036854775808',
    '99999999999999999999',
  ])('rejects %j', (value) => {
    expect(isValidUserId(value)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['a number', 4242],
    ['a bigint', 4242n],
    ['null', null],
    ['undefined', undefined],
    ['an object', { id: '4242' }],
  ])('rejects %s', (_label, value) => {
    expect(isValidUserId(value)).toBe(false);
  });
});
