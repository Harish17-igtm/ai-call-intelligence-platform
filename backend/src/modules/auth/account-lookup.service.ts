/**
 * Pre-login account lookup (Phase 2, Checkpoint 2.4).
 *
 * Finds the accounts a login identifier (email or employee code) may refer to, using ONLY
 * the approved SECURITY DEFINER function from database/migrations/012_create_tenant_security.sql:
 *
 *   auth_find_login_accounts(p_login_identifier TEXT, p_organization_code TEXT DEFAULT NULL)
 *   RETURNS TABLE (user_id BIGINT, organization_id VARCHAR(50), organization_status VARCHAR(20),
 *                  role_code VARCHAR(50), user_status VARCHAR(20), password_hash VARCHAR(255))
 *   -- trims the identifier and matches email / employee code case-insensitively,
 *   -- trims the organization code and matches it case-sensitively, ORDER BY user_id LIMIT 5.
 *
 * The query runs on the APPLICATION pool with NO tenant context (see queryLoginAccountRows in
 * src/database/connection.ts): no transaction, no set_config, no platform pool.
 *
 * Scope and limits of this module:
 * - Values are validated but passed to the database exactly as given (no trimming or case
 *   changes here), so matching follows the database function.
 * - Zero, one or several matches are reported as such. With several matches no account is
 *   chosen and no account data (in particular no password hash) is returned.
 * - Every returned row is validated. A malformed row makes the whole lookup fail with
 *   AccountLookupDataError: rows are never skipped.
 * - It does NOT verify passwords, issue tokens or make role / status decisions. SUPER_ADMIN
 *   and inactive accounts are returned unchanged for the login layer to reject explicitly.
 * - It never logs. Errors have fixed messages and never contain identifiers, SQL,
 *   parameters, password hashes, credentials or the original database error.
 * - The returned password hash is internal authentication data: it must never be logged,
 *   put in an HTTP response or passed to frontend-facing code.
 */
import { isValidOrganizationId, isValidUserId } from '../../common/tenant-identifiers.js';
import { DatabaseConfigurationError, queryLoginAccountRows } from '../../database/connection.js';

// ---------------------------------------------------------------------------
// Limits (from the schema)
// ---------------------------------------------------------------------------

/** users.email is VARCHAR(255) and employees.employee_code is shorter, so 255 characters. */
export const MAX_LOGIN_IDENTIFIER_LENGTH = 255;
/** organizations.organization_code is VARCHAR(50). */
export const MAX_ORGANIZATION_CODE_LENGTH = 50;
/** auth_find_login_accounts ends with LIMIT 5. */
const MAX_FUNCTION_ROWS = 5;

const ROLE_CODE_MAX_LENGTH = 50; // VARCHAR(50)
const PASSWORD_HASH_MAX_LENGTH = 255; // VARCHAR(255)

/** organizations.status and users.status share this CHECK list (migrations 001 and 003). */
const ACCOUNT_STATUSES = ['active', 'inactive', 'suspended'] as const;
const ALLOWED_INPUT_KEYS: ReadonlySet<string> = new Set(['loginIdentifier', 'organizationCode']);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** Caller input. Nothing else (no organization id, user id or role) is accepted. */
export interface AccountLookupInput {
  readonly loginIdentifier: string;
  /** Optional; omitted or null means "no organization filter" and is passed as SQL NULL. */
  readonly organizationCode?: string | null;
}

/**
 * One account row from auth_find_login_accounts. Organization fields are null only for an
 * account without an organization (SUPER_ADMIN). `roleCode` is returned as stored.
 */
export interface LoginAccount {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly organizationStatus: AccountStatus | null;
  readonly roleCode: string;
  readonly userStatus: AccountStatus;
  /** INTERNAL: never log, never return to a client. */
  readonly passwordHash: string;
}

export type AccountLookupResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'single'; readonly account: LoginAccount }
  | {
      readonly kind: 'ambiguous';
      /**
       * Number of matching rows the database RETURNED, not the total number of matching
       * accounts: auth_find_login_accounts ends with LIMIT 5, so this is 2 to 5.
       * - 2 to 4: exactly that many accounts matched.
       * - 5: AT LEAST five accounts matched (more may exist). Never present 5 as an exact total.
       */
      readonly matchCount: number;
    };

/** Infrastructure failure categories. Never "not found": that is a successful 'none' result. */
export type AccountLookupFailureCategory = 'configuration' | 'connection' | 'query' | 'unknown';

// ---------------------------------------------------------------------------
// Errors (fixed messages, no input values, no original error attached)
// ---------------------------------------------------------------------------

/** The caller's input is not acceptable. `field` names the field, never its value. */
export class AccountLookupInputError extends Error {
  readonly field: 'input' | 'loginIdentifier' | 'organizationCode';

  constructor(field: 'input' | 'loginIdentifier' | 'organizationCode') {
    super('The account lookup input is not valid.');
    this.name = 'AccountLookupInputError';
    this.field = field;
  }
}

/**
 * The lookup could not be performed (database or configuration problem). `category` is a
 * coarse classification; `databaseCode` is only an allow-listed SQLSTATE or network error
 * code (never a message). The original error is deliberately not attached.
 */
export class AccountLookupUnavailableError extends Error {
  readonly category: AccountLookupFailureCategory;
  readonly databaseCode: string | null;

  constructor(category: AccountLookupFailureCategory, databaseCode: string | null) {
    super('The account lookup is temporarily unavailable.');
    this.name = 'AccountLookupUnavailableError';
    this.category = category;
    this.databaseCode = databaseCode;
  }
}

/** The database returned rows that do not match the approved function's result contract. */
export class AccountLookupDataError extends Error {
  constructor() {
    super('The account lookup returned unexpected data.');
    this.name = 'AccountLookupDataError';
  }
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

/** Length in characters (code points), as PostgreSQL counts VARCHAR length. */
const characterLength = (value: string): number => [...value].length;

/**
 * Non-empty, not whitespace-only, within the limit, and without NUL (which PostgreSQL text
 * cannot hold). The value itself is NOT changed.
 */
const isAcceptableText = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !value.includes('\u0000') &&
  characterLength(value) <= maxLength;

function validateInput(input: unknown): { loginIdentifier: string; organizationCode: string | null } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new AccountLookupInputError('input');
  }
  if (!Object.keys(input).every((key) => ALLOWED_INPUT_KEYS.has(key))) {
    throw new AccountLookupInputError('input');
  }
  const { loginIdentifier, organizationCode } = input as Record<string, unknown>;
  if (!isAcceptableText(loginIdentifier, MAX_LOGIN_IDENTIFIER_LENGTH)) {
    throw new AccountLookupInputError('loginIdentifier');
  }
  if (organizationCode === undefined || organizationCode === null) {
    return { loginIdentifier, organizationCode: null };
  }
  if (!isAcceptableText(organizationCode, MAX_ORGANIZATION_CODE_LENGTH)) {
    throw new AccountLookupInputError('organizationCode');
  }
  return { loginIdentifier, organizationCode };
}

// ---------------------------------------------------------------------------
// Row validation
// ---------------------------------------------------------------------------

const EXPECTED_COLUMNS = [
  'user_id',
  'organization_id',
  'organization_status',
  'role_code',
  'user_status',
  'password_hash',
] as const;

const isAccountStatus = (value: unknown): value is AccountStatus =>
  typeof value === 'string' && (ACCOUNT_STATUSES as readonly string[]).includes(value);

const isBoundedNonBlank = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && characterLength(value) <= maxLength;

function toLoginAccount(row: unknown): LoginAccount {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    throw new AccountLookupDataError();
  }
  const keys = Object.keys(row);
  if (keys.length !== EXPECTED_COLUMNS.length || !EXPECTED_COLUMNS.every((column) => keys.includes(column))) {
    throw new AccountLookupDataError();
  }
  const values = row as Record<(typeof EXPECTED_COLUMNS)[number], unknown>;
  const userId = values.user_id;
  const organizationId = values.organization_id;
  const organizationStatus = values.organization_status;
  const roleCode = values.role_code;
  const userStatus = values.user_status;
  const passwordHash = values.password_hash;

  // Organization id and status come from one LEFT JOIN: both present or both null. User and
  // organization ids follow the shared tenant identifier rules (G7), so an id that a token or
  // transaction would refuse is reported here as unexpected data.
  const organizationValid =
    (organizationId === null && organizationStatus === null) ||
    (isValidOrganizationId(organizationId) && isAccountStatus(organizationStatus));

  if (
    !isValidUserId(userId) ||
    !organizationValid ||
    !isBoundedNonBlank(roleCode, ROLE_CODE_MAX_LENGTH) ||
    !isAccountStatus(userStatus) ||
    !isBoundedNonBlank(passwordHash, PASSWORD_HASH_MAX_LENGTH)
  ) {
    throw new AccountLookupDataError();
  }
  return {
    userId,
    organizationId: organizationId as string | null,
    organizationStatus: organizationStatus as AccountStatus | null,
    roleCode,
    userStatus,
    passwordHash,
  };
}

function toResult(rows: unknown): AccountLookupResult {
  if (!Array.isArray(rows) || rows.length > MAX_FUNCTION_ROWS) {
    throw new AccountLookupDataError();
  }
  // Validate EVERY row first: a malformed row fails the lookup, it is never skipped.
  const accounts = rows.map((row: unknown) => toLoginAccount(row));
  // employees.user_id is UNIQUE, so the same user can never appear twice.
  if (new Set(accounts.map((account) => account.userId)).size !== accounts.length) {
    throw new AccountLookupDataError();
  }
  const [first] = accounts;
  if (first === undefined) {
    return { kind: 'none' };
  }
  if (accounts.length === 1) {
    return { kind: 'single', account: first };
  }
  // Several accounts match: none is chosen and no account data leaves this module.
  // accounts.length is capped by the function's LIMIT 5, so 5 means "at least five".
  return { kind: 'ambiguous', matchCount: accounts.length };
}

// ---------------------------------------------------------------------------
// Error categorization (allow-listed codes only)
// ---------------------------------------------------------------------------

const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;

/** Network-level failures reaching the database server. */
const CONNECTION_ERRNO_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

/** SQLSTATEs meaning the database setup (login, grants, migrations) is wrong. */
const CONFIGURATION_SQLSTATES: ReadonlySet<string> = new Set([
  '3D000', // invalid_catalog_name (database does not exist)
  '42501', // insufficient_privilege (EXECUTE not granted)
  '42883', // undefined_function (migration not applied)
]);

/** SQLSTATEs meaning the server or connection went away. */
const CONNECTION_SQLSTATES: ReadonlySet<string> = new Set([
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);

function categorize(error: unknown): AccountLookupUnavailableError {
  if (error instanceof DatabaseConfigurationError) {
    return new AccountLookupUnavailableError('configuration', null);
  }
  const code: unknown = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && CONNECTION_ERRNO_CODES.has(code)) {
    return new AccountLookupUnavailableError('connection', code);
  }
  if (typeof code === 'string' && SQLSTATE_PATTERN.test(code)) {
    // Class 28: invalid authorization (login rejected).
    if (code.startsWith('28') || CONFIGURATION_SQLSTATES.has(code)) {
      return new AccountLookupUnavailableError('configuration', code);
    }
    // Class 08: connection exception; class 53: insufficient resources.
    if (code.startsWith('08') || code.startsWith('53') || CONNECTION_SQLSTATES.has(code)) {
      return new AccountLookupUnavailableError('connection', code);
    }
    return new AccountLookupUnavailableError('query', code);
  }
  return new AccountLookupUnavailableError('unknown', null);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Looks up the accounts matching a login identifier (and optional organization code).
 *
 * Returns { kind: 'none' }, { kind: 'single', account } or { kind: 'ambiguous', matchCount }
 * (matchCount = rows returned, capped at 5 by the SQL function; 5 means "at least five").
 * Throws AccountLookupInputError for invalid input (before any database access),
 * AccountLookupUnavailableError for database / configuration failures, and
 * AccountLookupDataError for rows that break the function's result contract.
 */
export async function findLoginAccounts(input: AccountLookupInput): Promise<AccountLookupResult> {
  const { loginIdentifier, organizationCode } = validateInput(input);

  let rows: unknown;
  try {
    rows = await queryLoginAccountRows(loginIdentifier, organizationCode);
  } catch (error: unknown) {
    // The original error (which may contain SQL, parameters or server details) is discarded.
    throw categorize(error);
  }
  return toResult(rows);
}
