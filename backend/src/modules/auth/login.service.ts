/**
 * Tenant login (Phase 2, Checkpoint 2.4 / Y4 Stage 1).
 *
 * Owner-approved rules:
 * - The organization code is REQUIRED for every tenant login (AMB, Option A).
 * - Every credential failure produces the same InvalidCredentialsError: unknown account,
 *   several matching accounts, wrong password, unusable stored hash, SUPER_ADMIN or other
 *   non-tenant account, and inactive / suspended user, organization or employee.
 * - Every attempt that reaches the password check performs exactly ONE Argon2id verification:
 *   against the account's hash when exactly one account matched, otherwise against a dummy
 *   hash, so the response time does not reveal whether an account exists.
 * - Account, role and organization statuses are evaluated only after the password matched.
 * - DD-03: an employee record linked to the user must have employment_status 'active'. It is
 *   read inside withTenantTransaction, with the organization and user taken from the
 *   database row of the account whose password was just verified (never from the request).
 *   A user without an employee record is not blocked by this rule.
 * - DD-02: SUPER_ADMIN (and any account without an organization) never logs in here.
 * - The access token is created last, only after every check passed (token.service.ts).
 *
 * This module never logs. Errors carry fixed messages and never contain the organization code,
 * the login identifier, the password, the stored hash or a database error. The `reason` on
 * InvalidCredentialsError is for server-side logging only and must never be sent to a client.
 */
import { randomBytes } from 'node:crypto';
import { withTenantTransaction } from '../../database/connection.js';
import { AccountLookupInputError, findLoginAccounts } from './account-lookup.service.js';
import { InvalidPasswordHashError, MAX_PASSWORD_BYTES, hashPassword, verifyPassword } from './password.service.js';
import { createTenantAccessToken } from './token.service.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Tenant role codes that may log in here (database/seeds/README.md). SUPER_ADMIN never may. */
export const TENANT_LOGIN_ROLE_CODES: ReadonlySet<string> = new Set(['COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE']);

const ALLOWED_INPUT_KEYS: ReadonlySet<string> = new Set(['organizationCode', 'loginIdentifier', 'password']);

/** DD-03 check. Runs under RLS in the account's own organization; user_id is a bound parameter. */
const EMPLOYEE_STATUS_SQL = 'SELECT employment_status FROM public.employees WHERE user_id = $1';

// ---------------------------------------------------------------------------
// Types and errors
// ---------------------------------------------------------------------------

export interface LoginInput {
  readonly organizationCode: string;
  readonly loginIdentifier: string;
  readonly password: string;
}

/** The only data a successful login returns. Never contains a password hash. */
export interface LoginSuccess {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresAt: number;
  readonly user: {
    readonly userId: string;
    readonly organizationId: string;
    readonly roleCode: string;
  };
}

/** Server-side classification of a credential failure. Never sent to a client. */
export type LoginFailureReason =
  | 'no_account'
  | 'ambiguous_account'
  | 'wrong_password'
  | 'invalid_stored_hash'
  | 'platform_account'
  | 'role_not_allowed'
  | 'user_not_active'
  | 'organization_not_active'
  | 'employee_not_active';

/** The request itself is malformed (safe to map to HTTP 400). `field` names the field only. */
export class LoginInputError extends Error {
  readonly field: 'input' | 'organizationCode' | 'loginIdentifier' | 'password';

  constructor(field: 'input' | 'organizationCode' | 'loginIdentifier' | 'password') {
    super('The login request is not valid.');
    this.name = 'LoginInputError';
    this.field = field;
  }
}

/** One generic credential failure for every case (safe to map to HTTP 401). */
export class InvalidCredentialsError extends Error {
  /** For server-side logging only. Never put this in an HTTP response. */
  readonly reason: LoginFailureReason;

  constructor(reason: LoginFailureReason) {
    super('Invalid organization code, login ID or password.');
    this.name = 'InvalidCredentialsError';
    this.reason = reason;
  }
}

/** Login could not be completed for infrastructure reasons (safe to map to HTTP 503). */
export class LoginUnavailableError extends Error {
  constructor() {
    super('Login is temporarily unavailable.');
    this.name = 'LoginUnavailableError';
  }
}

// ---------------------------------------------------------------------------
// Input validation (content rules of the identifier and organization code are enforced by
// the account lookup service; this layer adds presence and the password limits)
// ---------------------------------------------------------------------------

function validateLoginInput(input: unknown): LoginInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new LoginInputError('input');
  }
  if (!Object.keys(input).every((key) => ALLOWED_INPUT_KEYS.has(key))) {
    throw new LoginInputError('input');
  }
  const { organizationCode, loginIdentifier, password } = input as Record<string, unknown>;
  if (typeof organizationCode !== 'string') {
    throw new LoginInputError('organizationCode');
  }
  if (typeof loginIdentifier !== 'string') {
    throw new LoginInputError('loginIdentifier');
  }
  if (typeof password !== 'string' || password.length === 0 || Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new LoginInputError('password');
  }
  return { organizationCode, loginIdentifier, password };
}

// ---------------------------------------------------------------------------
// Password verification with a constant amount of Argon2id work
// ---------------------------------------------------------------------------

let dummyHashPromise: Promise<string> | undefined;

/** A hash of a random secret, created once per process with the approved parameters. */
function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString('base64url')).catch((error: unknown) => {
    dummyHashPromise = undefined;
    throw error;
  });
  return dummyHashPromise;
}

/**
 * Creates the dummy hash ahead of the first login so that the first failed attempt is not
 * slower than later ones. Safe to call more than once.
 */
export async function prepareLoginService(): Promise<void> {
  try {
    await getDummyHash();
  } catch {
    throw new LoginUnavailableError();
  }
}

/** One Argon2id verification whose result is ignored. */
async function runDummyVerification(password: string): Promise<void> {
  try {
    await verifyPassword(password, await getDummyHash());
  } catch {
    throw new LoginUnavailableError();
  }
}

type PasswordOutcome = 'match' | 'mismatch' | 'invalid_hash';

async function checkPassword(password: string, storedHash: string): Promise<PasswordOutcome> {
  try {
    return (await verifyPassword(password, storedHash)) ? 'match' : 'mismatch';
  } catch (error: unknown) {
    if (error instanceof InvalidPasswordHashError) {
      // The unusable hash was rejected without Argon2 work: do that work now so this path
      // takes as long as a normal attempt.
      await runDummyVerification(password);
      return 'invalid_hash';
    }
    throw new LoginUnavailableError();
  }
}

// ---------------------------------------------------------------------------
// DD-03: employee status inside the account's own tenant transaction
// ---------------------------------------------------------------------------

/** True when the user has no employee record or an active one; false when it is inactive. */
async function employeeAllowsLogin(organizationId: string, userId: string): Promise<boolean> {
  let rows: readonly Record<string, unknown>[];
  try {
    rows = await withTenantTransaction({ organizationId, userId }, async (client) => {
      const result = await client.query(EMPLOYEE_STATUS_SQL, [userId]);
      return result.rows;
    });
  } catch {
    throw new LoginUnavailableError();
  }
  if (rows.length > 1) {
    // employees.user_id is UNIQUE (migration 005): more than one row breaks the schema contract.
    throw new LoginUnavailableError();
  }
  const [row] = rows;
  if (row === undefined) {
    return true;
  }
  const status = row['employment_status'];
  if (status === 'active') {
    return true;
  }
  if (status === 'inactive') {
    return false;
  }
  // Not one of the values allowed by chk_employees_status: fail closed.
  throw new LoginUnavailableError();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Authenticates a tenant user and returns an access token.
 *
 * Throws LoginInputError for a malformed request (before any database access),
 * InvalidCredentialsError for every credential or account-status failure, and
 * LoginUnavailableError for database, hashing or token-configuration failures.
 */
export async function login(input: unknown): Promise<LoginSuccess> {
  const { organizationCode, loginIdentifier, password } = validateLoginInput(input);

  let lookup: Awaited<ReturnType<typeof findLoginAccounts>>;
  try {
    lookup = await findLoginAccounts({ loginIdentifier, organizationCode });
  } catch (error: unknown) {
    if (error instanceof AccountLookupInputError) {
      throw new LoginInputError(error.field);
    }
    throw new LoginUnavailableError();
  }

  if (lookup.kind !== 'single') {
    await runDummyVerification(password);
    throw new InvalidCredentialsError(lookup.kind === 'none' ? 'no_account' : 'ambiguous_account');
  }

  const { account } = lookup;
  const outcome = await checkPassword(password, account.passwordHash);
  if (outcome === 'invalid_hash') {
    throw new InvalidCredentialsError('invalid_stored_hash');
  }
  if (outcome === 'mismatch') {
    throw new InvalidCredentialsError('wrong_password');
  }

  // Statuses are evaluated only after the password matched.
  const organizationId = account.organizationId;
  if (account.roleCode === 'SUPER_ADMIN' || organizationId === null) {
    throw new InvalidCredentialsError('platform_account');
  }
  if (!TENANT_LOGIN_ROLE_CODES.has(account.roleCode)) {
    throw new InvalidCredentialsError('role_not_allowed');
  }
  if (account.userStatus !== 'active') {
    throw new InvalidCredentialsError('user_not_active');
  }
  if (account.organizationStatus !== 'active') {
    throw new InvalidCredentialsError('organization_not_active');
  }
  if (!(await employeeAllowsLogin(organizationId, account.userId))) {
    throw new InvalidCredentialsError('employee_not_active');
  }

  let issued: Awaited<ReturnType<typeof createTenantAccessToken>>;
  try {
    issued = await createTenantAccessToken({
      userId: account.userId,
      organizationId,
      roleCode: account.roleCode,
    });
  } catch {
    throw new LoginUnavailableError();
  }

  return {
    accessToken: issued.token,
    tokenType: 'Bearer',
    expiresAt: issued.expiresAt,
    user: { userId: account.userId, organizationId, roleCode: account.roleCode },
  };
}
