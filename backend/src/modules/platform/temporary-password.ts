/**
 * One-time temporary password for a newly created Company Admin. Cryptographically secure (node:crypto randomInt, rejection sampling, so no
 * modulo bias), 20 characters, at least one lower-case letter, upper-case letter, digit and symbol, no look-alike characters
 * (0/O, 1/l/I). It is returned to the Super Admin ONCE, hashed with Argon2id before it goes anywhere near the database, and never logged.
 * Since migration 022 the account is created with must_change_password = FALSE: this first password works as the normal password until the
 * administrator changes it voluntarily.
 */
import { randomInt } from 'node:crypto';

const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SYMBOLS = '!#$%&*+-=?@^_';
export const TEMPORARY_PASSWORD_LENGTH = 20;
const ALL = LOWER + UPPER + DIGITS + SYMBOLS;

const pick = (alphabet: string): string => alphabet[randomInt(alphabet.length)] ?? alphabet[0] ?? '';

export function generateTemporaryPassword(): string {
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(SYMBOLS)];
  while (chars.length < TEMPORARY_PASSWORD_LENGTH) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i -= 1) {   // Fisher-Yates with a secure source
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j] ?? '', chars[i] ?? ''];
  }
  return chars.join('');
}
