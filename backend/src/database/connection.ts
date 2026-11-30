/**
 * PostgreSQL connection foundation (Phase 2, Checkpoint 2.2).
 *
 * Two strictly separated pools:
 *
 *  - appPool (private): ordinary application traffic, using ONLY the application login
 *    role (DB_APP_USER, a member of ai_call_app). Row-Level Security always applies.
 *    It is reachable only through withTenantTransaction(), which sets the tenant context,
 *    through withOrganizationSetupTransaction(), which sets only the organization for the
 *    one-time C4 first-administrator setup (a single allowed caller), and through
 *    queryLoginAccountRows(), which runs ONLY the fixed pre-login lookup
 *    (auth_find_login_accounts) without any tenant context.
 *
 *  - platformPool (private): configured ONLY with the platform login role
 *    (DB_PLATFORM_USER, BYPASSRLS + member of ai_call_platform). It never falls back to
 *    the application credentials or to the postgres superuser; if the platform
 *    credentials are not configured, creating it fails with
 *    PlatformDatabaseNotConfiguredError.
 *
 *    Two exports reach the platform pool, and BOTH hand out arbitrary SQL under BYPASSRLS, so
 *    only named modules may import them (tests/unit/platform-import-boundary.test.ts):
 *      - withPlatformTransaction: no actor context. Used ONLY by the platform authentication
 *        middleware to re-check the account of a presented token.
 *      - withPlatformActorTransaction (design D10): takes a verified PlatformActorId, checks in
 *        the transaction that the database connection really is the platform identity, sets the
 *        actor transaction-locally, re-checks that the actor is an active Super Admin, and
 *        commits business writes and the audit insert together. Only the platform repository
 *        may call it.
 *    A PlatformActorId can only be produced by platformActorFromVerifiedUserId(), which only
 *    the platform authentication middleware may call.
 *
 * Pools are created lazily on first use, so importing this module creates no pool and
 * opens no connection (it only loads the shared logger, which validates the environment
 * like everywhere else in the backend). Creating a pg Pool does not connect either: a
 * connection is opened only when a transaction helper requests a client.
 *
 * Tenant context (database/migrations/012_create_tenant_security.sql): the RLS policies
 * read app_current_organization_id() and app_current_user_id(), which read the settings
 * 'app.current_organization_id' and 'app.current_user_id' (the user id cast to BIGINT).
 * Migration 014 reads the audit actor through app_current_user_id(). Both settings are
 * set with set_config(name, value, true), which is TRANSACTION-LOCAL: they disappear at
 * COMMIT or ROLLBACK and can never leak to the next user of a pooled connection.
 *
 * Logging: only an error type (never messages, stack traces, SQL, parameters, connection
 * strings or credentials). Errors thrown by queries are passed on unchanged to the
 * caller; the central error middleware decides what the client sees (never internals).
 */
import { Pool } from 'pg';
import type { PoolClient, PoolConfig, QueryResult, QueryResultRow } from 'pg';
import { logger } from '../common/logger.js';
import { isValidOrganizationId, isValidUserId } from '../common/tenant-identifiers.js';
import { getEnvironment } from '../config/environment.js';
import { APP_LOGIN_EXPECTATION, PLATFORM_LOGIN_EXPECTATION, checkLoginIdentity } from './login-identity.js';

// ---------------------------------------------------------------------------
// Public types and errors
// ---------------------------------------------------------------------------

/**
 * Tenant identity for one request. MUST be taken from a verified authentication token,
 * never from a request body, URL, query string or header supplied by the client.
 *
 * - organizationId: organizations.organization_id (VARCHAR(50)).
 * - userId: users.user_id (BIGINT), as a decimal string, as pg returns BIGINT values.
 */
export interface AuthenticatedTenantContext {
  readonly organizationId: string;
  readonly userId: string;
}

/**
 * The only database access given to a transaction callback: parameterized queries on the
 * transaction's own connection, while the callback is running.
 *
 * At runtime this is a frozen object whose only member is query(text, values?). It does not
 * expose the pooled client, the pool, release(), end() or event listeners. Once the callback's
 * promise settles, every further call (also through a kept reference) is refused without
 * reaching the database, so it can never run inside a later transaction. Only SQL text with an
 * optional array of values is accepted: no query objects, named statements, streams or
 * callbacks.
 *
 * Callback contract. SQL text is never parsed; the helper enforces only what is stated below.
 * - Pass every value as a parameter, and await every query before returning.
 * - Never end the transaction (COMMIT / ROLLBACK), change the tenant settings, SET ROLE or
 *   change any other session state.
 * - If the callback ends the transaction, leaves its state unknown, or returns while queries
 *   are still running, the helper fails without committing and discards the connection.
 *   Other session changes are not detected, because no session reset is run.
 */
export interface TransactionQueryClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

/** Raised when a tenant context is missing or malformed. Contains no identifiers. */
export class TenantContextError extends Error {
  constructor() {
    super('A valid authenticated tenant context is required for this database operation.');
    this.name = 'TenantContextError';
  }
}

/** Raised when platform database access is requested but no platform login is configured. */
export class PlatformDatabaseNotConfiguredError extends Error {
  constructor() {
    super('Platform database access is not configured.');
    this.name = 'PlatformDatabaseNotConfiguredError';
  }
}

/**
 * Raised when the connection checked out for a platform operation is NOT the platform identity according to the database itself
 * (public.app_is_platform_identity(), migration 018). The connection is discarded, never reused.
 */
export class PlatformIdentityRejectedError extends Error {
  constructor() {
    super('The database connection is not the platform identity.');
    this.name = 'PlatformIdentityRejectedError';
  }
}

/** Raised when the acting user is not an active Super Admin at the moment the platform transaction starts. */
export class PlatformActorRejectedError extends Error {
  constructor() {
    super('The acting user is not an active Super Admin.');
    this.name = 'PlatformActorRejectedError';
  }
}

declare const platformActorBrand: unique symbol;

/**
 * A user id that has been VERIFIED as the authenticated platform actor. The only legitimate producer is the platform
 * authentication middleware (see tests/unit/platform-import-boundary.test.ts); request data must never be passed here.
 */
export type PlatformActorId = string & { readonly [platformActorBrand]: true };

/** Brands an already-verified platform user id. Rejects anything that is not a plain positive BIGINT. */
export function platformActorFromVerifiedUserId(userId: string): PlatformActorId {
  if (typeof userId !== 'string' || !/^[1-9][0-9]{0,17}$/.test(userId)) {
    throw new PlatformActorRejectedError();
  }
  return userId as PlatformActorId;
}

/** Raised when the configured credentials violate the pool-separation rules. */
export class DatabaseConfigurationError extends Error {
  constructor() {
    super('The database login configuration is not allowed.');
    this.name = 'DatabaseConfigurationError';
  }
}

// ---------------------------------------------------------------------------
// Fixed SQL (no caller-supplied SQL, no caller-supplied setting names)
// ---------------------------------------------------------------------------

/** Transaction-local (is_local = true), and schema-qualified so search_path cannot redirect it. */
const SET_TENANT_CONTEXT_SQL =
  "SELECT pg_catalog.set_config('app.current_organization_id', $1, true), " +
  "pg_catalog.set_config('app.current_user_id', $2, true)";

/**
 * ONE-TIME ORGANIZATION SETUP ONLY (C4 first COMPANY_ADMIN): nobody is signed in yet, so there is
 * no user id. Sets app.current_organization_id for this transaction and clears
 * app.current_user_id; both transaction-local and schema-qualified, like SET_TENANT_CONTEXT_SQL.
 */
const SET_ORGANIZATION_SETUP_CONTEXT_SQL =
  "SELECT pg_catalog.set_config('app.current_organization_id', $1, true), " +
  "pg_catalog.set_config('app.current_user_id', '', true)";

/**
 * The one fixed pre-login statement: the approved SECURITY DEFINER lookup function
 * (database/migrations/012_create_tenant_security.sql). Both values are bound parameters.
 */
const FIND_LOGIN_ACCOUNTS_SQL =
  'SELECT user_id, organization_id, organization_status, role_code, user_status, password_hash ' +
  'FROM public.auth_find_login_accounts($1, $2)';

// ---------------------------------------------------------------------------
// Pool settings (conservative)
// ---------------------------------------------------------------------------

const IDLE_TIMEOUT_MS = 30_000;
const CONNECTION_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = 30_000;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;
const PLATFORM_POOL_MAX = 2;

const SAFE_ERROR_NAME = /^[A-Za-z0-9_]{1,64}$/;

/** Only the error's type is ever logged by this module. */
const errorType = (error: unknown): string =>
  error instanceof Error && SAFE_ERROR_NAME.test(error.name) ? error.name : typeof error;

// ---------------------------------------------------------------------------
// Pools (private, lazily created) and their lifecycle
// ---------------------------------------------------------------------------

type PoolName = 'app' | 'platform';

let appPool: Pool | undefined;
let platformPool: Pool | undefined;

/**
 * Database lifecycle. It is terminal for the life of the process: OPEN -> CLOSING -> CLOSED.
 * - OPEN: pools are created lazily on first use.
 * - CLOSING, from the first closeDatabasePools() call: no pool is created and no client is
 *   acquired. Transactions that already hold a client finish and release it normally.
 * - CLOSED: every pool has ended. Database access keeps failing, and pools are never
 *   recreated.
 */
type DatabaseLifecycle = 'open' | 'closing' | 'closed';
let lifecycle: DatabaseLifecycle = 'open';
/** The one shared close operation; every closeDatabasePools() caller receives this promise. */
let closeOperation: Promise<void> | undefined;

/**
 * Raised when database access is requested after closing has begun. Not exported, so the
 * module's public API is unchanged; callers can recognise it by its name.
 */
class DatabaseUnavailableError extends Error {
  constructor() {
    super('Database access is not available because the database connections are closing or closed.');
    this.name = 'DatabaseUnavailableError';
  }
}

/** Raised by closeDatabasePools() when a pool could not be closed. Not exported. */
class DatabasePoolCloseError extends Error {
  constructor() {
    super('One or more database pools could not be closed.');
    this.name = 'DatabasePoolCloseError';
  }
}

/** Refuses every new database operation once closing has begun, before any pool is touched. */
function assertDatabaseOpen(): void {
  if (lifecycle !== 'open') {
    throw new DatabaseUnavailableError();
  }
}

/**
 * Pools whose login failed the identity check (G3; see login-identity.ts). Such a pool stays
 * unusable until the process restarts: there is no retry into an unverified pool.
 */
const identityRejected: Record<PoolName, boolean> = { app: false, platform: false };

const IDENTITY_FAILED_MESSAGE = 'PostgreSQL login identity check failed; pool disabled until restart';

const isSuperuserName = (user: string): boolean => user.trim().toLowerCase() === 'postgres';

function createPool(name: PoolName, user: string, password: string, max: number): Pool {
  const { database } = getEnvironment();
  const expectation = name === 'app' ? APP_LOGIN_EXPECTATION : PLATFORM_LOGIN_EXPECTATION;
  const config: PoolConfig = {
    host: database.host,
    port: database.port,
    database: database.name,
    user,
    password,
    ssl: database.ssl ? { rejectUnauthorized: true } : false,
    max,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    application_name: name === 'app' ? 'ai-call-api' : 'ai-call-api-platform',
    // G3: before pg-pool hands a new physical connection to any caller, the connection proves
    // its PostgreSQL identity with the fixed catalog query in login-identity.ts.
    // - pg-pool 3.14.0 awaits this hook with its own error listener already attached
    //   (index.js L270, L288-304).
    // - A rejection closes the connection and fails the waiting request.
    // - Any failure disables this pool until the process restarts.
    onConnect: async (client) => {
      if (identityRejected[name]) {
        throw new DatabaseConfigurationError();
      }
      const failures = await checkLoginIdentity(client, user, expectation);
      if (failures.length > 0) {
        identityRejected[name] = true;
        logger.error({ pool: name, checks: failures }, IDENTITY_FAILED_MESSAGE);
        throw new DatabaseConfigurationError();
      }
    },
  };
  const pool = new Pool(config);
  // An idle client can fail (for example the server restarts). Without this listener the
  // error would crash the process; it is logged with its type only.
  pool.on('error', (error) => {
    logger.error({ pool: name, error: { type: errorType(error) } }, 'PostgreSQL idle client error');
  });
  return pool;
}

function getAppPool(): Pool {
  assertDatabaseOpen();
  if (identityRejected.app) {
    throw new DatabaseConfigurationError();
  }
  if (appPool === undefined) {
    const { database } = getEnvironment();
    if (isSuperuserName(database.app.user)) {
      throw new DatabaseConfigurationError();
    }
    appPool = createPool('app', database.app.user, database.app.password, database.poolMax);
  }
  return appPool;
}

/**
 * Private and currently UNUSED: kept so the platform pool's configuration rules (separate
 * credentials, no fallback, not postgres, not the app login, at most 2 connections) are
 * defined in one place. It must stay unexported; see the module comment about the future
 * authorization boundary.
 */
function getPlatformPool(): Pool {
  assertDatabaseOpen();
  if (identityRejected.platform) {
    throw new DatabaseConfigurationError();
  }
  if (platformPool === undefined) {
    const { database } = getEnvironment();
    const platform = database.platform;
    if (platform === null) {
      throw new PlatformDatabaseNotConfiguredError();
    }
    if (
      isSuperuserName(platform.user) ||
      platform.user.trim().toLowerCase() === database.app.user.trim().toLowerCase()
    ) {
      throw new DatabaseConfigurationError();
    }
    platformPool = createPool(
      'platform',
      platform.user,
      platform.password,
      Math.min(PLATFORM_POOL_MAX, database.poolMax),
    );
  }
  return platformPool;
}

// ---------------------------------------------------------------------------
// Context validation (before any connection is requested)
// The identifier rules are shared with the token service and the account lookup (G7).
// ---------------------------------------------------------------------------

function assertTenantContext(context: AuthenticatedTenantContext): void {
  if (!isValidOrganizationId(context.organizationId) || !isValidUserId(context.userId)) {
    throw new TenantContextError();
  }
}

// ---------------------------------------------------------------------------
// Transaction core
// ---------------------------------------------------------------------------

/**
 * Raised when PostgreSQL ends a transaction without committing it. This happens when the
 * transaction had failed (status 'E', for example because the callback caught a query error),
 * when COMMIT was answered with another command, or when the connection failed while the
 * callback ran. Contains no SQL, parameters, identifiers or server details.
 *
 * This error and the two below are deliberately not exported, so the module's public API is
 * unchanged; callers can recognise them by their names.
 */
class TransactionNotCommittedError extends Error {
  constructor() {
    super('The database transaction was not committed; no changes were saved.');
    this.name = 'TransactionNotCommittedError';
  }
}

/**
 * Raised when the callback leaves the transaction in a state the helper cannot verify:
 * - it ended the transaction itself (COMMIT or ROLLBACK);
 * - PostgreSQL reports no known state;
 * - it returned while queries it started were still running.
 * The helper did not commit. Whether the callback itself committed anything cannot be known
 * here.
 */
class TransactionOutcomeUnknownError extends Error {
  constructor() {
    super('The database transaction was ended or left incomplete by its callback; its outcome is unknown.');
    this.name = 'TransactionOutcomeUnknownError';
  }
}

/** Raised when a callback's query object is used after the callback has finished. Nothing is sent. */
class InactiveTransactionClientError extends Error {
  constructor() {
    super('This database transaction is no longer active; the query was not sent.');
    this.name = 'InactiveTransactionClientError';
  }
}

/** The object handed to a callback, and the helper's control over it. */
interface CallbackScope {
  readonly queryClient: TransactionQueryClient;
  /**
   * Ends the callback's access: every later query is refused without reaching the client.
   * Then waits for the queries the callback had already started, without ever cutting them
   * off, and resolves to true if any were still running.
   */
  close(): Promise<boolean>;
}

/**
 * Creates the callback's TransactionQueryClient for one transaction. The pooled client is only
 * captured in this closure: no property or method of the returned object exposes it.
 */
function createCallbackScope(client: PoolClient): CallbackScope {
  let active = true;
  const running = new Set<Promise<unknown>>();

  const query = async <R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>> => {
    // Checked synchronously, before anything else: a refused call never reaches the client.
    if (!active) {
      throw new InactiveTransactionClientError();
    }
    // Only SQL text and an optional array of values, whatever a caller casts: no query
    // objects (named statements, streams) and no callback-style calls.
    if (typeof text !== 'string' || (values !== undefined && !Array.isArray(values))) {
      throw new TypeError('A transaction query takes SQL text and an optional array of values.');
    }
    // A copy, so later changes to the caller's array cannot alter a query waiting in pg's queue.
    const pending = client.query<R>(text, values === undefined ? undefined : [...values]);
    running.add(pending);
    try {
      return await pending;
    } finally {
      running.delete(pending);
    }
  };

  return {
    queryClient: Object.freeze({ query }),
    async close(): Promise<boolean> {
      active = false;
      if (running.size === 0) {
        return false;
      }
      await Promise.allSettled([...running]);
      return true;
    },
  };
}

/**
 * True while PostgreSQL reports an open transaction block: 'T' (in progress) or 'E' (failed,
 * waiting for ROLLBACK). False for 'I' (no transaction) and null (unknown). pg 8.23.1 stores
 * the status of every ReadyForQuery message before it completes the query, so the value is
 * current whenever none of this client's queries is running.
 */
function isTransactionOpen(client: PoolClient): boolean {
  const status = client.getTransactionStatus();
  return status === 'T' || status === 'E';
}

/**
 * Runs `work` in one transaction on one client:
 * BEGIN -> fixed context statement -> work -> checks -> COMMIT. The result of `work` is
 * returned only when PostgreSQL confirms the commit (command tag COMMIT).
 *
 * When `work` settles, its query object is closed, and any queries it left running are allowed
 * to finish. Then the outcome is decided as follows:
 * - work returned with queries still running: no COMMIT; the client is discarded;
 *   TransactionOutcomeUnknownError.
 * - Status 'I' or null (the callback ended the transaction itself, or the state is unknown):
 *   no COMMIT or ROLLBACK; the client is discarded; TransactionOutcomeUnknownError.
 * - The connection failed (see onClientError), or status 'E': no COMMIT;
 *   TransactionNotCommittedError. A failed transaction is rolled back first.
 * - Status 'T': COMMIT. Any reply other than the COMMIT tag gives
 *   TransactionNotCommittedError, with no second ROLLBACK.
 * - work threw: its ORIGINAL error is rethrown. If the status is 'T' or 'E' a ROLLBACK is sent
 *   first; otherwise the client is discarded instead.
 * - BEGIN, the context statement or COMMIT failed: ROLLBACK (unless the client is being
 *   discarded), then the ORIGINAL error is rethrown.
 *
 * The client is released exactly once. A discarded client is released with `true`, so pg-pool
 * closes it instead of reusing it, and PostgreSQL rolls back whatever is still open on it.
 *
 * No session reset (approved decision): no RESET ROLE, RESET ALL or DISCARD ALL is run before a
 * client goes back to the pool. Tenant isolation relies on the transaction-local context, which
 * every transaction sets for itself (pg_catalog.set_config(..., true)). Session-level changes
 * made by a callback (SET, set_config(..., false), SET ROLE, temporary objects) are forbidden
 * by the callback contract (TransactionQueryClient) but are not detected.
 */
async function runInTransaction<T>(
  pool: Pool,
  poolName: PoolName,
  contextSql: string | null,
  contextParams: readonly string[],
  work: (client: TransactionQueryClient) => Promise<T>,
  verifyContext?: (rows: readonly unknown[]) => void,
): Promise<T> {
  const client = await pool.connect();
  let discardClient = false;
  let connectionFailed = false;
  let transactionEnded = false;

  // pg-pool removes its own 'error' listener from a client while it is checked out and
  // re-attaches it when the client is released. A pg client emits 'error' when its
  // connection fails (socket error, unexpected disconnect, or a server error while no query
  // is running, such as the idle-in-transaction timeout). With no listener, Node would throw
  // that event as an uncaught exception, so one is attached before any query is sent.
  const onClientError = (error: unknown): void => {
    connectionFailed = true;
    discardClient = true;
    logger.error(
      { pool: poolName, error: { type: errorType(error) } },
      'PostgreSQL connection error during transaction; connection will be discarded',
    );
  };
  client.on('error', onClientError);

  try {
    await client.query('BEGIN');
    if (contextSql !== null) {
      const contextResult = await client.query(contextSql, [...contextParams]);
      if (verifyContext !== undefined) {
        try {
          verifyContext(contextResult.rows);
        } catch (verificationError: unknown) {
          // A connection that is not the expected identity is never returned to the pool.
          if (verificationError instanceof PlatformIdentityRejectedError) {
            discardClient = true;
          }
          throw verificationError;
        }
      }
    }

    const scope = createCallbackScope(client);
    let result: T;
    try {
      result = await work(scope.queryClient);
    } catch (callbackError: unknown) {
      await scope.close();
      if (!isTransactionOpen(client)) {
        // The callback ended the transaction itself, or the state is unknown. Nothing can be
        // rolled back safely on this connection, so it is discarded instead.
        discardClient = true;
      }
      throw callbackError;
    }

    if (await scope.close()) {
      // Queries were still running when the callback returned. They have now finished, but
      // this transaction is never committed and the connection is not reused.
      discardClient = true;
      throw new TransactionOutcomeUnknownError();
    }
    if (!isTransactionOpen(client)) {
      // A successful return is not proof of an open transaction: the callback ended it
      // itself ('I'), or the state is unknown (null).
      discardClient = true;
      throw new TransactionOutcomeUnknownError();
    }
    if (connectionFailed || client.getTransactionStatus() === 'E') {
      // COMMIT cannot succeed on a failed connection (PostgreSQL rolls back the open
      // transaction when the connection closes), and a failed transaction is rolled back
      // below. Never report either as a success.
      throw new TransactionNotCommittedError();
    }
    const commit = await client.query('COMMIT');
    // Once COMMIT has been answered, PostgreSQL has ended the transaction block, whatever
    // the command tag.
    transactionEnded = true;
    if (commit.command !== 'COMMIT') {
      // PostgreSQL answers COMMIT with ROLLBACK when the transaction had already failed.
      throw new TransactionNotCommittedError();
    }
    return result;
  } catch (error: unknown) {
    // ROLLBACK only while a transaction may still be open on a connection that is kept. A
    // connection being discarded (failed, or left in an unknown state) is closed instead, and
    // PostgreSQL rolls back whatever is still open on it.
    if (!transactionEnded && !discardClient) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError: unknown) {
        // Never hide the original error. The connection state is unknown, so discard it.
        discardClient = true;
        logger.error(
          { pool: poolName, error: { type: errorType(rollbackError) } },
          'PostgreSQL rollback failed; connection discarded',
        );
      }
    }
    throw error;
  } finally {
    // Both calls run synchronously, so no 'error' event can arrive between them, and
    // pg-pool re-attaches its own listener as the first step of release().
    client.removeListener('error', onClientError);
    client.release(discardClient);
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Runs `work` inside a transaction on the application pool with the tenant context set
 * transaction-locally (set_config(..., true)) to the given organization and user.
 *
 * The context MUST come from a verified authentication token. A missing or malformed
 * context is rejected with TenantContextError before any connection is requested.
 *
 * `work` receives a TransactionQueryClient, never the pooled client; see its callback
 * contract.
 *
 * Resolves with the result of `work` only after PostgreSQL has confirmed the COMMIT.
 * Otherwise it rejects with one of these:
 * - the original error;
 * - an error named 'TransactionNotCommittedError': PostgreSQL ended the transaction without
 *   committing;
 * - an error named 'TransactionOutcomeUnknownError': the callback ended the transaction itself,
 *   left queries running, or left its state unknown. The connection is then discarded.
 */
export async function withTenantTransaction<T>(
  context: AuthenticatedTenantContext,
  work: (client: TransactionQueryClient) => Promise<T>,
): Promise<T> {
  assertTenantContext(context);
  return runInTransaction(getAppPool(), 'app', SET_TENANT_CONTEXT_SQL, [context.organizationId, context.userId], work);
}

/**
 * ONE-TIME ORGANIZATION SETUP ONLY (C4 first COMPANY_ADMIN): nobody is signed in yet, so there is
 * no user id. Runs `work` in a transaction on the application pool with
 * app.current_organization_id set to `organizationId` and app.current_user_id cleared, both
 * transaction-local. Everything else is identical to withTenantTransaction: the same pool, the
 * same login identity check, the same callback contract, and the result is returned only after
 * PostgreSQL has confirmed the COMMIT. Row-Level Security applies.
 *
 * Only src/scripts/provision-company-admin.ts may use it
 * (tests/unit/provisioning-import-boundary.test.ts). A malformed organization id is rejected
 * with TenantContextError before any connection is requested.
 */
export async function withOrganizationSetupTransaction<T>(
  organizationId: string,
  work: (client: TransactionQueryClient) => Promise<T>,
): Promise<T> {
  if (!isValidOrganizationId(organizationId)) {
    throw new TenantContextError();
  }
  return runInTransaction(getAppPool(), 'app', SET_ORGANIZATION_SETUP_CONTEXT_SQL, [organizationId], work);
}

/**
 * Private platform database transaction used only by platform authentication and
 * authorization. It never falls back to the application or tenant pool.
 */
export async function withPlatformTransaction<T>(
  work: (client: TransactionQueryClient) => Promise<T>,
): Promise<T> {
  return runInTransaction(getPlatformPool(), 'platform', null, [], work);
}

/**
 * First statement of every verified platform transaction (design D10), after BEGIN:
 *  - the database itself says whether this connection is the platform identity (migration 018);
 *  - the verified actor id is set TRANSACTION-LOCALLY (is_local = true), so it can never outlive the transaction or leak to the
 *    next user of a pooled connection; the audit trigger compares audit_logs.user_id against it;
 *  - the actor must be an ACTIVE Super Admin right now (a token issued before a suspension stops working immediately).
 * $1 is always cast explicitly so the parameter has one unambiguous type.
 */
const PLATFORM_ACTOR_CONTEXT_SQL =
  'SELECT public.app_is_platform_identity() AS platform_identity, ' +
  "set_config('app.current_user_id', $1::text, true) AS actor_setting, " +
  '(SELECT count(*) FROM public.users u JOIN public.roles r ON r.role_id = u.role_id ' +
  "WHERE u.user_id = $1::text::bigint AND u.organization_id IS NULL AND r.role_code = 'SUPER_ADMIN' AND u.status = 'active') AS active_super_admins";

function verifyPlatformActorContext(actor: PlatformActorId): (rows: readonly unknown[]) => void {
  return (rows) => {
    const row = rows.length === 1 ? (rows[0] as Record<string, unknown>) : undefined;
    if (row === undefined || row['platform_identity'] !== true) {
      throw new PlatformIdentityRejectedError();
    }
    if (row['actor_setting'] !== actor) {
      // The setting did not take: treat the connection as untrustworthy.
      throw new PlatformIdentityRejectedError();
    }
    if (Number(row['active_super_admins']) !== 1) {
      throw new PlatformActorRejectedError();
    }
  };
}

/**
 * Runs `work` in ONE transaction on the PRIVATE platform pool with a verified actor (design D10). Business writes and the
 * audit insert made inside `work` commit or roll back together; a failed audit write rolls the business change back.
 *
 * The callback receives a TransactionQueryClient (arbitrary SQL under BYPASSRLS), so this function must only be called from
 * the platform repository module; tests/unit/platform-import-boundary.test.ts enforces that.
 */
export async function withPlatformActorTransaction<T>(
  actor: PlatformActorId,
  work: (client: TransactionQueryClient) => Promise<T>,
): Promise<T> {
  return runInTransaction(getPlatformPool(), 'platform', PLATFORM_ACTOR_CONTEXT_SQL, [actor], work, verifyPlatformActorContext(actor));
}

/**
 * Pre-login account lookup on the APPLICATION pool, with NO tenant context (nobody is
 * authenticated yet). Runs only the fixed auth_find_login_accounts($1, $2) statement with
 * bound parameters, as a single statement outside any explicit transaction: no BEGIN and
 * no set_config. It accepts no SQL and is not a general query helper.
 *
 * Values are passed exactly as given (the SQL function trims and compares them itself).
 * Rows are returned unvalidated; the auth module validates them. They contain password
 * hashes: server-side use only, never logged. Query errors are passed on unchanged.
 */
export async function queryLoginAccountRows(
  loginIdentifier: string,
  organizationCode: string | null,
): Promise<readonly Record<string, unknown>[]> {
  const result = await getAppPool().query<Record<string, unknown>>(FIND_LOGIN_ACCOUNTS_SQL, [
    loginIdentifier,
    organizationCode,
  ]);
  return result.rows;
}

/**
 * Closes the database pools for graceful shutdown: OPEN -> CLOSING -> CLOSED.
 *
 * - The close runs once, and every caller receives the same promise.
 * - From the first call on, no pool is created and no client is acquired.
 * - Transactions that already hold a client finish normally, because pg-pool's end() waits
 *   until every checked-out client has been released (pg-pool index.js L133-143, L488-499).
 * - Resolves when every created pool has ended. Safe to call when no pool was ever created, and
 *   safe to call again at any time.
 * - Rejects with an error named 'DatabasePoolCloseError' if a pool could not be closed; the
 *   database stays closed either way.
 *
 * Opens no connection.
 */
export function closeDatabasePools(): Promise<void> {
  closeOperation ??= endAllPools();
  return closeOperation;
}

async function endAllPools(): Promise<void> {
  // Runs synchronously up to the first await, so CLOSING is set before any caller resumes.
  lifecycle = 'closing';
  const pools: [PoolName, Pool][] = [];
  if (appPool !== undefined) {
    pools.push(['app', appPool]);
  }
  if (platformPool !== undefined) {
    pools.push(['platform', platformPool]);
  }
  const results = await Promise.allSettled(pools.map(([, pool]) => pool.end()));
  lifecycle = 'closed';
  let failed = false;
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      failed = true;
      logger.error(
        { pool: pools[index]?.[0], error: { type: errorType(result.reason) } },
        'PostgreSQL pool could not be closed',
      );
    }
  });
  if (failed) {
    throw new DatabasePoolCloseError();
  }
}
