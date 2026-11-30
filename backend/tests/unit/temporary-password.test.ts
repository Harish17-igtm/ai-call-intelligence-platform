/** Unit tests for src/modules/platform/temporary-password.ts. No database, network or .env access. */
import { describe, expect, it } from 'vitest';
import { TEMPORARY_PASSWORD_LENGTH, generateTemporaryPassword } from '../../src/modules/platform/temporary-password.js';

describe('generateTemporaryPassword', () => {
  const samples = Array.from({ length: 500 }, () => generateTemporaryPassword());

  it('is 20 characters, long enough for the 12-character password policy', () => {
    expect(TEMPORARY_PASSWORD_LENGTH).toBe(20);
    for (const p of samples) expect(p).toHaveLength(20);
  });

  it('always contains a lower-case letter, an upper-case letter, a digit and a symbol', () => {
    for (const p of samples) {
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).toMatch(/[!#$%&*+\-=?@^_]/);
    }
  });

  it('never uses look-alike characters (0 O 1 l I) or spaces and is plain printable ASCII', () => {
    for (const p of samples) {
      expect(p).not.toMatch(/[0O1lI\s]/);
      expect(p).toMatch(/^[\x21-\x7e]+$/);
    }
  });

  it('is different every time (500 samples, no repeats) and its characters are spread over the whole alphabet', () => {
    expect(new Set(samples).size).toBe(500);
    const seen = new Set(samples.join('').split(''));
    expect(seen.size).toBeGreaterThan(55);
  });
});
