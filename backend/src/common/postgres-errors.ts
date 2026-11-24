/**
 * Recognizes the few PostgreSQL error codes (SQLSTATE) that services translate into a client
 * answer, such as "already exists" (409). Only the code is read: never the message, detail,
 * constraint name or any value, which may contain user data.
 *
 * SQLSTATE values: PostgreSQL documentation, Appendix A "PostgreSQL Error Codes".
 */

/** unique_violation: a unique constraint or unique index rejected the row. */
export const UNIQUE_VIOLATION = '23505';

/** foreign_key_violation: a referenced row does not exist (or is not visible). */
export const FOREIGN_KEY_VIOLATION = '23503';

/** The SQLSTATE of a pg error, or undefined for anything else. */
export function postgresErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const code: unknown = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

export const isUniqueViolation = (error: unknown): boolean => postgresErrorCode(error) === UNIQUE_VIOLATION;

export const isForeignKeyViolation = (error: unknown): boolean => postgresErrorCode(error) === FOREIGN_KEY_VIOLATION;
