/** Platform-only password verification and timing equalization. */
import { randomBytes } from 'node:crypto';
import {
  InvalidPasswordHashError,
  InvalidPasswordError,
  MAX_PASSWORD_BYTES,
  hashPassword,
  verifyPassword,
} from '../auth/password.service.js';

let dummyHashPromise: Promise<string> | undefined;

async function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString('base64url')).catch((error: unknown) => {
    dummyHashPromise = undefined;
    throw error;
  });
  return dummyHashPromise;
}

export class PlatformPasswordVerificationError extends Error {
  constructor() {
    super('Platform authentication could not be completed.');
    this.name = 'PlatformPasswordVerificationError';
  }
}

export type PlatformPasswordResult = 'match' | 'mismatch' | 'invalid_hash';

/** Performs one Argon2id verification, using a process-local random dummy hash when needed. */
export async function verifyPlatformPassword(
  password: string,
  storedHash: string | null,
): Promise<PlatformPasswordResult> {
  if (typeof password !== 'string' || password.length === 0 || Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new InvalidPasswordError();
  }

  if (storedHash === null) {
    try {
      await verifyPassword(password, await getDummyHash());
      return 'mismatch';
    } catch {
      throw new PlatformPasswordVerificationError();
    }
  }

  try {
    return (await verifyPassword(password, storedHash)) ? 'match' : 'mismatch';
  } catch (error: unknown) {
    if (error instanceof InvalidPasswordHashError) {
      try {
        await verifyPassword(password, await getDummyHash());
        return 'invalid_hash';
      } catch {
        throw new PlatformPasswordVerificationError();
      }
    }
    throw new PlatformPasswordVerificationError();
  }
}

/** Prepares dummy work before a future platform login route is made available. */
export async function preparePlatformPasswordVerification(): Promise<void> {
  try {
    await getDummyHash();
  } catch {
    throw new PlatformPasswordVerificationError();
  }
}
