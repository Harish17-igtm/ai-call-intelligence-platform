/**
 * Tenant identifier rules (Phase 2, Checkpoint 2.2, G7).
 *
 * Shared by the transaction helper (src/database/connection.ts), the access-token service and
 * the account lookup's result validation, so all three accept exactly the same identifiers.
 *
 * The identifier format is unchanged. Only unsafe characters are now rejected.
 *
 * Organization id (organizations.organization_id, VARCHAR(50)) is a string that:
 * - has 1 to 50 UTF-16 code units;
 * - has no leading or trailing whitespace;
 * - contains no Unicode control characters (general category Cc: U+0000-U+001F, U+007F-U+009F);
 * - is well-formed UTF-16. An unpaired surrogate would otherwise be replaced by U+FFFD when the
 *   value is sent to PostgreSQL, so the value checked would not be the value used.
 * Letters from any script stay valid, and values are never changed or normalized.
 *
 * User id (users.user_id, BIGINT) is a positive decimal string without sign or leading zeros,
 * at most 9223372036854775807. This is how pg returns BIGINT values.
 *
 * Login identifiers and organization codes are not tenant identifiers. They keep their own
 * rules (src/modules/auth/account-lookup.service.ts).
 */

/** organizations.organization_id is VARCHAR(50); the limit is counted in UTF-16 code units. */
export const ORGANIZATION_ID_MAX_LENGTH = 50;

/** A positive BIGINT written in decimal, without sign or leading zeros. */
const USER_ID_PATTERN = /^[1-9][0-9]{0,18}$/;
const BIGINT_MAX = 9_223_372_036_854_775_807n;

/** Unicode general category Cc: C0 controls, DEL and C1 controls. */
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

/** True for an acceptable organization id (see the module comment). */
export function isValidOrganizationId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ORGANIZATION_ID_MAX_LENGTH &&
    value.trim() === value &&
    value.isWellFormed() &&
    !CONTROL_CHARACTER.test(value)
  );
}

/**
 * Employee id (employees.employee_id, UUID since migration 017): the canonical 8-4-4-4-12 hexadecimal
 * form, no braces, no urn prefix, no surrounding space. Upper case is accepted from callers and
 * normalized to the lower case that PostgreSQL and pg return (see normalizeEmployeeId).
 */
const EMPLOYEE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for an acceptable employee id: a UUID in canonical text form. */
export function isValidEmployeeId(value: unknown): value is string {
  return typeof value === 'string' && EMPLOYEE_ID_PATTERN.test(value);
}

/** Lower-cases a valid employee id so equal ids always compare equal; null for anything invalid. */
export function normalizeEmployeeId(value: unknown): string | null {
  return isValidEmployeeId(value) ? value.toLowerCase() : null;
}

/** True for an acceptable user id: a positive BIGINT as a decimal string. */
export function isValidUserId(value: unknown): value is string {
  return typeof value === 'string' && USER_ID_PATTERN.test(value) && BigInt(value) <= BIGINT_MAX;
}
