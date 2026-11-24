/**
 * Password hashing (Phase 2, Checkpoint 2.4).
 *
 * Owner decision: passwords are hashed with Argon2id using the `argon2` package. This is
 * the project's implementation choice for secure password storage; it is not an SRS
 * requirement in itself.
 *
 * Rules:
 * - Argon2id only, with the fixed parameters below. There is no fallback to any other
 *   algorithm; a stored hash that is not Argon2id is rejected.
 * - Passwords are used exactly as given: never trimmed or normalized.
 * - A password must be non-empty and at most MAX_PASSWORD_BYTES bytes in UTF-8. The limit
 *   bounds hashing work for attacker-supplied input.
 * - Hashes are stored in the library's standard encoded form, which carries the algorithm,
 *   version, parameters and salt (for example "$argon2id$v=19$m=19456,t=2,p=1$...").
 * - Verification uses the library's own verify function (no custom comparison).
 * - This module never logs, and its errors never contain a password or a hash.
 */
import { argon2id, hash, verify } from 'argon2';

/** Maximum accepted password length in UTF-8 bytes (not characters). */
export const MAX_PASSWORD_BYTES = 1024;

/** Argon2id parameters (owner-approved). Memory cost is in KiB. */
const ARGON2ID_OPTIONS = {
  type: argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  saltLength: 16,
  hashLength: 32,
} as const;

/** Every stored hash must be an Argon2id encoded hash. */
const ARGON2ID_PREFIX = '$argon2id$';

/** The password is missing, empty or longer than MAX_PASSWORD_BYTES. Contains no input. */
export class InvalidPasswordError extends Error {
  constructor() {
    super(`The password must be between 1 and ${MAX_PASSWORD_BYTES} bytes long.`);
    this.name = 'InvalidPasswordError';
  }
}

/** The stored hash is not a usable Argon2id hash. Contains no hash data. */
export class InvalidPasswordHashError extends Error {
  constructor() {
    super('The stored password hash is not a valid Argon2id hash.');
    this.name = 'InvalidPasswordHashError';
  }
}

/** Hashing failed inside the library. Contains no password data. */
export class PasswordHashingError extends Error {
  constructor() {
    super('The password could not be hashed.');
    this.name = 'PasswordHashingError';
  }
}

function assertValidPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length === 0) {
    throw new InvalidPasswordError();
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new InvalidPasswordError();
  }
}

/**
 * Hashes a password with Argon2id and returns the standard encoded hash.
 * Throws InvalidPasswordError for an empty or oversized password.
 */
export async function hashPassword(password: string): Promise<string> {
  assertValidPassword(password);
  try {
    return await hash(password, ARGON2ID_OPTIONS);
  } catch {
    // The library error is discarded so nothing about the input can leak.
    throw new PasswordHashingError();
  }
}

/**
 * Verifies a password against a stored Argon2id hash.
 *
 * Returns true for a match and false for a wrong password.
 * Throws InvalidPasswordError for an empty or oversized password, and
 * InvalidPasswordHashError when the stored hash is not a valid Argon2id hash
 * (wrong algorithm, malformed or unreadable).
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  assertValidPassword(password);
  if (typeof storedHash !== 'string' || !storedHash.startsWith(ARGON2ID_PREFIX)) {
    throw new InvalidPasswordHashError();
  }
  try {
    return await verify(storedHash, password);
  } catch {
    // A malformed hash makes the library throw; its error is discarded.
    throw new InvalidPasswordHashError();
  }
}
