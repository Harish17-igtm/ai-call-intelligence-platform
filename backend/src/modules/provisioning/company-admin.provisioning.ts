/**
 * C4 first COMPANY_ADMIN provisioning: the core logic of the one-time tool
 * src/scripts/provision-company-admin.ts (C4 Stage 3; owner-approved design P4-A..P4-E).
 *
 * The future administrator types their own full name, email address and password (twice,
 * hidden). The password is hashed with the existing Argon2id service and the account is created
 * in ONE transaction on the application pool, under Row-Level Security with only the
 * organization set (withOrganizationSetupTransaction). Nothing is invented, generated, printed or
 * logged: the result is one fixed RESULT line (describeOutcome) and an exit code (exitCodeOf).
 *
 * It stops before any prompt or database access unless: the arguments are exactly
 * --organization-id=<id> and --confirm-database=<name>; stdin and stdout are a terminal;
 * NODE_ENV is not production; and both the configured database and --confirm-database are
 * ai_call_m1_scratch. It refuses to create a second COMPANY_ADMIN for the organization, and an
 * account whose email equals an existing email or employee code there (an ambiguous login).
 * No employee record is created (owner decision D2).
 *
 * This module performs no I/O itself: the terminal, the hashing and the transaction are passed
 * in, so every path is unit-tested without a database
 * (tests/unit/company-admin.provisioning.test.ts).
 */
import { isValidOrganizationId } from '../../common/tenant-identifiers.js';
import { PromptCancelledError, type TerminalPrompter } from '../../common/terminal-prompt.js';
import type { TransactionQueryClient } from '../../database/connection.js';
import { MAX_PASSWORD_BYTES } from '../auth/password.service.js';

/** The only database this tool may write to (owner decision P4-A). */
export const SCRATCH_DATABASE_NAME = 'ai_call_m1_scratch';

/** Owner decision P4-C: at least 12 characters (Unicode code points), at most 1024 bytes. */
export const MIN_PASSWORD_CHARACTERS = 12;

/** users.full_name is VARCHAR(150); users.email is VARCHAR(255) (migration 003). */
export const MAX_FULL_NAME_LENGTH = 150;
export const MAX_EMAIL_LENGTH = 255;

const ORGANIZATION_ARGUMENT = '--organization-id=';
const CONFIRM_DATABASE_ARGUMENT = '--confirm-database=';
const LOCK_KEY_PREFIX = 'c4.first_company_admin:';
const UNIQUE_VIOLATION = '23505';
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
/** Printable ASCII without the space: PostgreSQL lower() and JavaScript agree on these. */
const PRINTABLE_ASCII_WITHOUT_SPACE = /^[!-~]+$/;

// ---------------------------------------------------------------------------
// Fixed SQL (every value is a bound parameter; nothing here comes from the user as SQL)
// ---------------------------------------------------------------------------

/** Serializes concurrent runs for one organization until COMMIT or ROLLBACK. */
export const LOCK_SQL = 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))';

export const ORGANIZATION_SQL = 'SELECT status FROM public.organizations WHERE organization_id = $1';

export const ROLE_SQL = "SELECT role_id FROM public.roles WHERE role_code = 'COMPANY_ADMIN'";

export const EXISTING_ADMINS_SQL =
  'SELECT count(*)::integer AS admins ' +
  'FROM public.users u JOIN public.roles r ON r.role_id = u.role_id ' +
  "WHERE u.organization_id = $1 AND r.role_code = 'COMPANY_ADMIN'";

/** Both login identifiers (email and employee code) must stay unambiguous inside the organization. */
export const IDENTIFIER_TAKEN_SQL =
  'SELECT (EXISTS (SELECT 1 FROM public.users WHERE organization_id = $1 AND lower(email) = $2) ' +
  'OR EXISTS (SELECT 1 FROM public.employees WHERE organization_id = $1 AND lower(employee_code) = $2)) AS taken';

export const INSERT_USER_SQL =
  'INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status) ' +
  "VALUES ($1, $2, $3, $4, $5, 'active') RETURNING user_id";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ProvisioningArguments {
  readonly organizationId: string;
  readonly confirmDatabase: string;
}

export interface ProvisioningDependencies {
  readonly environment: { readonly databaseName: string; readonly isProduction: boolean };
  /** isInteractiveTerminal(process.stdin, process.stdout). */
  readonly interactiveTerminal: boolean;
  readonly prompter: TerminalPrompter;
  readonly hashPassword: (password: string) => Promise<string>;
  /** withOrganizationSetupTransaction (src/database/connection.ts). */
  readonly runSetupTransaction: <T>(
    organizationId: string,
    work: (client: TransactionQueryClient) => Promise<T>,
  ) => Promise<T>;
}

/** Stopped before anything was read from the database or saved (exit code 2). */
export type StopReason =
  | 'bad_arguments'
  | 'not_interactive'
  | 'production'
  | 'wrong_database'
  | 'cancelled'
  | 'configuration';

/** Refused; the transaction (if one was started) was rolled back (exit code 1). */
export type RefusalReason =
  | 'invalid_name'
  | 'invalid_email'
  | 'password_too_short'
  | 'password_too_long'
  | 'password_mismatch'
  | 'organization_unavailable'
  | 'role_missing'
  | 'already_provisioned';

export type ProvisioningOutcome =
  | { readonly kind: 'created'; readonly organizationId: string; readonly userId: string }
  | { readonly kind: 'refused'; readonly reason: RefusalReason }
  | { readonly kind: 'stopped'; readonly reason: StopReason }
  | { readonly kind: 'failed' };

/** A precondition failed inside the transaction; thrown so that the transaction rolls back. */
class ProvisioningRefusal extends Error {
  readonly reason: RefusalReason;

  constructor(reason: RefusalReason) {
    super('The first administrator was not created.');
    this.name = 'ProvisioningRefusal';
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------
// Input rules (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Exactly two arguments, each once: --organization-id=<valid organization id> and
 * --confirm-database=<name>. Anything else (for example an accidental --password=...) is refused.
 */
export function parseProvisioningArguments(argv: readonly string[]): ProvisioningArguments | null {
  if (argv.length !== 2) {
    return null;
  }
  let organizationId: string | undefined;
  let confirmDatabase: string | undefined;
  for (const argument of argv) {
    if (argument.startsWith(ORGANIZATION_ARGUMENT) && organizationId === undefined) {
      organizationId = argument.slice(ORGANIZATION_ARGUMENT.length);
    } else if (argument.startsWith(CONFIRM_DATABASE_ARGUMENT) && confirmDatabase === undefined) {
      confirmDatabase = argument.slice(CONFIRM_DATABASE_ARGUMENT.length);
    } else {
      return null;
    }
  }
  if (organizationId === undefined || confirmDatabase === undefined) {
    return null;
  }
  if (!isValidOrganizationId(organizationId) || confirmDatabase.length === 0) {
    return null;
  }
  return { organizationId, confirmDatabase };
}

/** Trimmed; 1 to 150 characters; no control characters. Null when not acceptable. */
export function normalizeFullName(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_FULL_NAME_LENGTH || !value.isWellFormed() || CONTROL_CHARACTER.test(value)) {
    return null;
  }
  return value;
}

/**
 * Trimmed and lower-cased, as the users table requires (chk_users_email_normalized); at most 255
 * characters; printable ASCII without spaces; exactly one '@' with text on both sides.
 */
export function normalizeEmail(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value.length === 0 || value.length > MAX_EMAIL_LENGTH || !PRINTABLE_ASCII_WITHOUT_SPACE.test(value)) {
    return null;
  }
  const at = value.indexOf('@');
  if (at <= 0 || at !== value.lastIndexOf('@') || at === value.length - 1) {
    return null;
  }
  return value;
}

/** Owner decision P4-C. Returns the problem, or null when the password is acceptable. */
export function checkPassword(
  password: string,
  confirmation: string,
): 'password_too_short' | 'password_too_long' | 'password_mismatch' | null {
  if ([...password].length < MIN_PASSWORD_CHARACTERS) {
    return 'password_too_short';
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return 'password_too_long';
  }
  if (password !== confirmation) {
    return 'password_mismatch';
  }
  return null;
}

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === UNIQUE_VIOLATION;

// ---------------------------------------------------------------------------
// The transaction
// ---------------------------------------------------------------------------

async function createFirstAdministrator(
  client: TransactionQueryClient,
  organizationId: string,
  fullName: string,
  email: string,
  passwordHash: string,
): Promise<string> {
  await client.query(LOCK_SQL, [`${LOCK_KEY_PREFIX}${organizationId}`]);

  const organization = await client.query<{ status: unknown }>(ORGANIZATION_SQL, [organizationId]);
  if (organization.rows.length !== 1 || organization.rows[0]?.status !== 'active') {
    throw new ProvisioningRefusal('organization_unavailable');
  }

  const role = await client.query<{ role_id: unknown }>(ROLE_SQL);
  const roleId = role.rows[0]?.role_id;
  if (role.rows.length !== 1 || typeof roleId !== 'string') {
    throw new ProvisioningRefusal('role_missing');
  }

  const admins = await client.query<{ admins: unknown }>(EXISTING_ADMINS_SQL, [organizationId]);
  if (admins.rows[0]?.admins !== 0) {
    throw new ProvisioningRefusal('already_provisioned');
  }

  const identifier = await client.query<{ taken: unknown }>(IDENTIFIER_TAKEN_SQL, [organizationId, email]);
  if (identifier.rows[0]?.taken !== false) {
    throw new ProvisioningRefusal('already_provisioned');
  }

  const inserted = await client.query<{ user_id: unknown }>(INSERT_USER_SQL, [
    organizationId,
    roleId,
    fullName,
    email,
    passwordHash,
  ]);
  const userId = inserted.rows[0]?.user_id;
  if (inserted.rows.length !== 1 || typeof userId !== 'string') {
    throw new Error('The new account could not be confirmed.');
  }
  return userId;
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

export async function provisionFirstCompanyAdmin(
  argv: readonly string[],
  dependencies: ProvisioningDependencies,
): Promise<ProvisioningOutcome> {
  const args = parseProvisioningArguments(argv);
  if (args === null) {
    return { kind: 'stopped', reason: 'bad_arguments' };
  }
  if (!dependencies.interactiveTerminal) {
    return { kind: 'stopped', reason: 'not_interactive' };
  }
  if (dependencies.environment.isProduction) {
    return { kind: 'stopped', reason: 'production' };
  }
  if (args.confirmDatabase !== SCRATCH_DATABASE_NAME || dependencies.environment.databaseName !== SCRATCH_DATABASE_NAME) {
    return { kind: 'stopped', reason: 'wrong_database' };
  }

  let rawName: string;
  let rawEmail: string;
  let password: string;
  let confirmation: string;
  try {
    rawName = await dependencies.prompter.askVisible('Full name of the first company administrator: ');
    rawEmail = await dependencies.prompter.askVisible('Email address: ');
    password = await dependencies.prompter.askHidden(
      `Password (hidden while you type; at least ${String(MIN_PASSWORD_CHARACTERS)} characters): `,
    );
    confirmation = await dependencies.prompter.askHidden('Type the same password again (hidden): ');
  } catch (error: unknown) {
    return error instanceof PromptCancelledError ? { kind: 'stopped', reason: 'cancelled' } : { kind: 'failed' };
  }

  const fullName = normalizeFullName(rawName);
  if (fullName === null) {
    return { kind: 'refused', reason: 'invalid_name' };
  }
  const email = normalizeEmail(rawEmail);
  if (email === null) {
    return { kind: 'refused', reason: 'invalid_email' };
  }
  const passwordProblem = checkPassword(password, confirmation);
  if (passwordProblem !== null) {
    return { kind: 'refused', reason: passwordProblem };
  }

  let passwordHash: string;
  try {
    passwordHash = await dependencies.hashPassword(password);
  } catch {
    return { kind: 'failed' };
  }

  try {
    const userId = await dependencies.runSetupTransaction(args.organizationId, (client) =>
      createFirstAdministrator(client, args.organizationId, fullName, email, passwordHash),
    );
    return { kind: 'created', organizationId: args.organizationId, userId };
  } catch (error: unknown) {
    if (error instanceof ProvisioningRefusal) {
      return { kind: 'refused', reason: error.reason };
    }
    if (isUniqueViolation(error)) {
      return { kind: 'refused', reason: 'already_provisioned' };
    }
    return { kind: 'failed' };
  }
}

// ---------------------------------------------------------------------------
// Output: one fixed line and an exit code. Never a name, email, password or hash.
// ---------------------------------------------------------------------------

const REFUSAL_TEXT: Readonly<Record<RefusalReason, string>> = {
  invalid_name: 'the full name must be 1 to 150 characters, with no control characters',
  invalid_email: 'the email address is not valid (one @, no spaces, at most 255 characters)',
  password_too_short: `the password must have at least ${String(MIN_PASSWORD_CHARACTERS)} characters`,
  password_too_long: `the password must be at most ${String(MAX_PASSWORD_BYTES)} bytes`,
  password_mismatch: 'the two passwords were not the same',
  organization_unavailable: 'the organization does not exist or is not active (run the C4 seed first)',
  role_missing: 'the COMPANY_ADMIN role does not exist',
  already_provisioned: 'an administrator already exists for this organization, or these details are already in use',
};

const STOP_TEXT: Readonly<Record<StopReason, string>> = {
  bad_arguments:
    'expected exactly --organization-id=<id> and --confirm-database=ai_call_m1_scratch; never pass a password as an argument',
  not_interactive: 'run this tool directly in a terminal; its input and output must not be redirected',
  production: 'this tool must not run in production',
  wrong_database:
    'this tool runs only against ai_call_m1_scratch (the configured database and --confirm-database must both be ai_call_m1_scratch)',
  cancelled: 'cancelled',
  configuration: 'the backend configuration could not be loaded',
};

export function describeOutcome(outcome: ProvisioningOutcome): string {
  switch (outcome.kind) {
    case 'created':
      return (
        `RESULT: CREATED - one COMPANY_ADMIN account for organization ${outcome.organizationId} ` +
        `(user_id ${outcome.userId}). The password and its hash were not printed or saved anywhere else.`
      );
    case 'refused':
      return `RESULT: REFUSED - ${REFUSAL_TEXT[outcome.reason]}. Nothing was saved.`;
    case 'stopped':
      return `RESULT: STOPPED - ${STOP_TEXT[outcome.reason]}. Nothing was saved.`;
    case 'failed':
      return (
        'RESULT: FAILED - an unexpected error occurred. If it happened while saving, run the read-only ' +
        'verification (database/seeds/c4_verify_readonly.sql) before trying again.'
      );
  }
}

export function exitCodeOf(outcome: ProvisioningOutcome): 0 | 1 | 2 | 3 {
  switch (outcome.kind) {
    case 'created':
      return 0;
    case 'refused':
      return 1;
    case 'stopped':
      return 2;
    case 'failed':
      return 3;
  }
}
