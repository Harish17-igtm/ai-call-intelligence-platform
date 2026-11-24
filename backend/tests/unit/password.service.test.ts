/**
 * Unit tests for the Argon2id password service.
 * Fabricated passwords only. No database, network or environment access.
 */
import { argon2i, hash as rawArgon2Hash } from 'argon2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InvalidPasswordError,
  InvalidPasswordHashError,
  MAX_PASSWORD_BYTES,
  hashPassword,
  verifyPassword,
} from '../../src/modules/auth/password.service.js';

const PASSWORD = 'Fabricated-Test-Password-7391!';
const OTHER_PASSWORD = 'Fabricated-Other-Password-8402!';

/** Standard encoded Argon2id hash with the approved parameters, 16-byte salt and 32-byte hash. */
const ENCODED_ARGON2ID = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;

describe('password.service (Argon2id)', { timeout: 30_000 }, () => {
  it('hashes a password into the standard encoded Argon2id format with the approved parameters', async () => {
    const encoded = await hashPassword(PASSWORD);
    expect(encoded).toMatch(ENCODED_ARGON2ID);
    expect(encoded).not.toContain(PASSWORD);
  });

  it('verifies the correct password', async () => {
    const encoded = await hashPassword(PASSWORD);
    await expect(verifyPassword(PASSWORD, encoded)).resolves.toBe(true);
  });

  it('rejects an incorrect password', async () => {
    const encoded = await hashPassword(PASSWORD);
    await expect(verifyPassword(OTHER_PASSWORD, encoded)).resolves.toBe(false);
  });

  it('produces different hashes for the same password (unique salts)', async () => {
    const first = await hashPassword(PASSWORD);
    const second = await hashPassword(PASSWORD);
    expect(first).not.toBe(second);
    await expect(verifyPassword(PASSWORD, first)).resolves.toBe(true);
    await expect(verifyPassword(PASSWORD, second)).resolves.toBe(true);
  });

  it('does not trim or normalize passwords', async () => {
    const withSpace = await hashPassword(`${PASSWORD} `);
    await expect(verifyPassword(PASSWORD, withSpace)).resolves.toBe(false);

    const composed = 'Café-Fabricated-1'; // "é" as one code point (NFC)
    const decomposed = 'Café-Fabricated-1'; // "e" + combining accent (NFD)
    const encoded = await hashPassword(composed);
    await expect(verifyPassword(composed, encoded)).resolves.toBe(true);
    await expect(verifyPassword(decomposed, encoded)).resolves.toBe(false);
  });

  it('rejects an empty password when hashing and verifying', async () => {
    const encoded = await hashPassword(PASSWORD);
    await expect(hashPassword('')).rejects.toBeInstanceOf(InvalidPasswordError);
    await expect(verifyPassword('', encoded)).rejects.toBeInstanceOf(InvalidPasswordError);
  });

  it(`accepts exactly ${MAX_PASSWORD_BYTES} UTF-8 bytes and rejects more`, async () => {
    expect(MAX_PASSWORD_BYTES).toBe(1024);
    const atLimit = 'a'.repeat(MAX_PASSWORD_BYTES);
    const encoded = await hashPassword(atLimit);
    await expect(verifyPassword(atLimit, encoded)).resolves.toBe(true);

    await expect(hashPassword('a'.repeat(MAX_PASSWORD_BYTES + 1))).rejects.toBeInstanceOf(InvalidPasswordError);
    await expect(verifyPassword('a'.repeat(MAX_PASSWORD_BYTES + 1), encoded)).rejects.toBeInstanceOf(
      InvalidPasswordError,
    );
  });

  it('measures the limit in bytes, not characters', async () => {
    const euro = '€'; // 3 bytes in UTF-8
    const underLimit = euro.repeat(341); // 1023 bytes
    const overLimit = euro.repeat(342); // 1026 bytes, but only 342 characters
    expect(Buffer.byteLength(underLimit, 'utf8')).toBe(1023);
    expect(Buffer.byteLength(overLimit, 'utf8')).toBe(1026);
    await expect(hashPassword(underLimit)).resolves.toMatch(ENCODED_ARGON2ID);
    await expect(hashPassword(overLimit)).rejects.toBeInstanceOf(InvalidPasswordError);
  });

  it('hashes and verifies Unicode passwords', async () => {
    const unicode = 'Pässwörd-தமிழ்-\u{1f510}-Fabricated';
    const encoded = await hashPassword(unicode);
    expect(encoded).toMatch(ENCODED_ARGON2ID);
    await expect(verifyPassword(unicode, encoded)).resolves.toBe(true);
    await expect(verifyPassword(`${unicode}x`, encoded)).resolves.toBe(false);
  });

  it('fails safely for malformed or non-Argon2id stored hashes', async () => {
    const argon2iHash = await rawArgon2Hash(PASSWORD, { type: argon2i });
    const malformed = [
      '',
      'not-a-hash',
      '$argon2id$',
      '$argon2id$v=19$m=19456,t=2,p=1$broken',
      '$argon2id$v=19$m=19456,t=2,p=1$!!!!$????',
      argon2iHash, // valid Argon2i hash: rejected, no fallback to another variant
    ];
    for (const storedHash of malformed) {
      const error = await verifyPassword(PASSWORD, storedHash).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(InvalidPasswordHashError);
      const message = error instanceof Error ? error.message : '';
      expect(message).not.toContain(PASSWORD);
      if (storedHash.length > 0) {
        expect(message).not.toContain(storedHash);
      }
    }
  });

  it('never includes the password or hash in error messages', async () => {
    const encoded = await hashPassword(PASSWORD);
    const errors: unknown[] = [];
    const oversized = `${PASSWORD}${'z'.repeat(MAX_PASSWORD_BYTES)}`;
    // A hash with extra text appended is still parseable by the library (the extra text is
    // read as part of the hash value), so it fails safely as a non-match instead of throwing.
    await expect(verifyPassword(PASSWORD, `${encoded}corrupted`)).resolves.toBe(false);

    for (const action of [
      () => hashPassword(oversized),
      () => verifyPassword(oversized, encoded),
      () => verifyPassword(PASSWORD, '$argon2id$v=19$m=19456,t=2,p=1$broken'),
    ]) {
      errors.push(await action().then(() => undefined, (caught: unknown) => caught));
    }
    for (const error of errors) {
      expect(error).toBeInstanceOf(Error);
      const text = error instanceof Error ? `${error.name} ${error.message} ${String(error.stack)}` : '';
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(encoded);
    }
  });

  describe('logging', () => {
    const captured: string[] = [];
    const record = (...args: unknown[]): void => {
      captured.push(args.map((arg) => String(arg)).join(' '));
    };

    beforeEach(() => {
      captured.length = 0;
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
        record(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      });
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
        record(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      });
      for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        vi.spyOn(console, method).mockImplementation(record);
      }
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('writes nothing containing passwords or hashes during hashing, verification or failures', async () => {
      const encoded = await hashPassword(PASSWORD);
      await verifyPassword(PASSWORD, encoded);
      await verifyPassword(OTHER_PASSWORD, encoded);
      await verifyPassword(PASSWORD, 'not-a-hash').catch(() => undefined);
      await hashPassword('').catch(() => undefined);

      const output = captured.join('\n');
      expect(output).not.toContain(PASSWORD);
      expect(output).not.toContain(OTHER_PASSWORD);
      expect(output).not.toContain(encoded);
      expect(captured).toHaveLength(0);
    });
  });
});
