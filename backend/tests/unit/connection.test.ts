/**
 * Unit tests for the tenant transaction helper in src/database/connection.ts
 * (withTenantTransaction -> runInTransaction), including these fixes:
 *
 *  - G1: PostgreSQL answers COMMIT with ROLLBACK when the transaction had already failed
 *        (for example, the callback caught a query error). The helper must reject instead
 *        of returning the callback's result.
 *  - G2: a checked-out pg client emits 'error' when its connection fails. The helper must
 *        handle it (no uncaught exception) and discard that client.
 *  - G6: the callback receives only a frozen query(text, values?) object that stops working
 *        once the callback finishes, and the helper checks the transaction status that
 *        PostgreSQL reports before it commits.
 *
 * No database, network or .env access: `pg` is replaced by a fake Pool, and fabricated
 * environment values are set with vi.stubEnv before the modules load. The fake clients are
 * real Node EventEmitters, like pg clients, so an 'error' event emitted with no listener
 * throws exactly as it would in production. The fake reproduces only the installed
 * pg-pool 3.14.0 / pg 8.23.1 behaviour that the helper relies on (node_modules sources):
 *
 *  - pg-pool connect() removes the pool's own 'error' listener from the client it hands out
 *    (pg-pool/index.js L342-344);
 *  - pg-pool release(err) throws when called twice (L369-378), re-attaches the pool's
 *    listener first (L385), and closes the client instead of keeping it idle when err is
 *    truthy or the client is no longer queryable (L392-397);
 *  - a pg client whose connection fails stops being queryable and emits 'error'
 *    synchronously (pg/lib/client.js L416-423); later queries are refused (L765-770);
 *  - pg stores the transaction status of every ReadyForQuery message ('I', 'T' or 'E') before
 *    it completes the query (client.js L390, L393). getTransactionStatus() returns it
 *    (L795-796). The fake follows only the command tags that open or close a transaction block
 *    (BEGIN gives 'T'; COMMIT and ROLLBACK give 'I'). Tests set 'E' or null explicitly.
 *
 * All identities, credentials and SQL values below are fabricated.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Fake pg module (hoisted so it is in place before connection.ts imports pg)
// ---------------------------------------------------------------------------

/** The part of a pg query result that the transaction helper reads. */
interface FakeQueryResult {
  readonly command: string | null;
  readonly rows: unknown[];
  readonly rowCount: number;
}

const fake = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events');

  const commandOf = (sql: string): string => (/^[A-Za-z]+/.exec(sql)?.[0] ?? '').toUpperCase();

  /** A successful result whose command tag is the statement's first word, as pg reports it. */
  const ok = (sql: string): Promise<FakeQueryResult> =>
    Promise.resolve({ command: commandOf(sql), rows: [], rowCount: 0 });

  type Responder = (
    client: FakeClient,
    sql: string,
    params: readonly unknown[] | undefined,
  ) => Promise<FakeQueryResult>;

  /** A query config object (pg QueryConfig); only the login identity check sends one. */
  type QueryConfigLike = Readonly<Record<string, unknown>>;

  /** Answers the login identity check that the pool's onConnect hook runs on a new client. */
  type IdentityResponder = (client: FakeClient, config: QueryConfigLike) => Promise<FakeQueryResult>;

  const defaultResponder: Responder = (_client, sql) => ok(sql);
  const state: { pools: FakePool[]; respond: Responder; identity: IdentityResponder; failEnd: boolean } = {
    pools: [],
    respond: defaultResponder,
    identity: () => Promise.reject(new Error('the identity responder is set in beforeEach')),
    failEnd: false,
  };

  /** A pg client stand-in. A real EventEmitter: an 'error' event with no listener throws. */
  class FakeClient extends EventEmitter {
    readonly pool: FakePool;
    /** Statements sent while the connection was usable, in order. */
    readonly sent: { readonly sql: string; readonly params: readonly unknown[] | undefined }[] = [];
    /** Statements refused because the connection had failed (pg client.js L765-770). */
    readonly refused: string[] = [];
    /** Number of 'error' listeners present at each release() call. */
    readonly errorListenersAtRelease: number[] = [];
    /** Stands in for pg-pool's idle listener (makeIdleListener, pg-pool index.js L51-64). */
    readonly poolIdleListener = vi.fn();
    /** Login identity checks received (query configs), kept apart from `sent`. */
    readonly identityChecks: QueryConfigLike[] = [];
    queryable = true;
    checkedOut = false;
    /** Connected, but still inside pg-pool's onConnect hook (index.js L288-304). */
    connecting = false;
    destroyed = false;
    /** The status pg reports from ReadyForQuery ('I' once connected); see the file header. */
    transactionStatus: 'I' | 'T' | 'E' | null = 'I';

    readonly query = vi.fn(async (sqlOrConfig: string | QueryConfigLike, params?: readonly unknown[]): Promise<FakeQueryResult> => {
      if (!this.queryable) {
        this.refused.push(typeof sqlOrConfig === 'string' ? sqlOrConfig : String(sqlOrConfig['text']));
        throw new Error('Client has encountered a connection error and is not queryable');
      }
      if (typeof sqlOrConfig !== 'string') {
        // Only the login identity check passes a query config (text and query_timeout).
        this.identityChecks.push(sqlOrConfig);
        return state.identity(this, sqlOrConfig);
      }
      const sql = sqlOrConfig;
      this.sent.push({ sql, params });
      const result = await state.respond(this, sql, params);
      // Updated before the query's promise settles, as in pg (client.js L390, L393).
      if (result.command === 'BEGIN') {
        this.transactionStatus = 'T';
      } else if (result.command === 'COMMIT' || result.command === 'ROLLBACK') {
        this.transactionStatus = 'I';
      }
      return result;
    });

    /** pg-pool _releaseOnce/_release (index.js L369-397 and L427). */
    readonly release = vi.fn((err?: unknown): void => {
      if (!this.checkedOut) {
        throw new Error('Release called on client which has already been released to the pool.');
      }
      this.checkedOut = false;
      this.errorListenersAtRelease.push(this.listenerCount('error'));
      this.on('error', this.poolIdleListener);
      // pg-pool closes the client instead of keeping it idle when err is truthy, the client is
      // no longer queryable, or the pool is ending (index.js L392-397).
      if (err || !this.queryable || this.pool.ending) {
        this.destroyed = true;
        this.pool.settleEnd();
        return;
      }
      this.pool.idle.push(this);
    });

    constructor(pool: FakePool) {
      super();
      this.pool = pool;
      this.on('error', this.poolIdleListener);
    }

    /**
     * pg Client._handleErrorEvent (client.js L416-423): the client stops being queryable and
     * emits 'error' synchronously. Returns EventEmitter.emit's result (true: a listener ran).
     */
    failConnection(error: Error): boolean {
      this.queryable = false;
      return this.emit('error', error);
    }

    /** pg Client.getTransactionStatus() (client.js L795-796). */
    getTransactionStatus(): 'I' | 'T' | 'E' | null {
      return this.transactionStatus;
    }
  }

  /** A pg Pool stand-in with pg-pool's checkout, release, onConnect, query and end behaviour. */
  class FakePool {
    readonly config: Record<string, unknown>;
    readonly clients: FakeClient[] = [];
    readonly idle: FakeClient[] = [];
    ending = false;
    private readonly endWaiters: (() => void)[] = [];
    readonly on = vi.fn();

    /**
     * pg-pool connect (index.js L191-192, L240-344):
     * - refused once the pool is ending;
     * - an idle client is reused;
     * - a new client first runs the onConnect hook, and a rejection closes it and fails the
     *   request;
     * - on checkout, the pool's own error listener is removed.
     */
    readonly connect = vi.fn(async (): Promise<FakeClient> => {
      if (this.ending) {
        throw new Error('Cannot use a pool after calling end on the pool');
      }
      let client = this.idle.pop();
      if (client === undefined) {
        client = new FakeClient(this);
        this.clients.push(client);
        const onConnect = this.config['onConnect'];
        if (typeof onConnect === 'function') {
          client.connecting = true;
          try {
            await (onConnect as (connected: FakeClient) => unknown)(client);
          } catch (error: unknown) {
            client.connecting = false;
            client.destroyed = true;
            this.settleEnd();
            throw error;
          }
          client.connecting = false;
        }
      }
      client.removeListener('error', client.poolIdleListener);
      client.checkedOut = true;
      return client;
    });

    /** pg-pool query (index.js L449-483): acquire a client, run one query, release the client. */
    readonly query = vi.fn(async (text: string, values?: readonly unknown[]): Promise<FakeQueryResult> => {
      const client = await this.connect();
      try {
        const result = await client.query(text, values);
        client.release();
        return result;
      } catch (error: unknown) {
        client.release(error);
        throw error;
      }
    });

    /**
     * pg-pool end (index.js L133-143, L488-499):
     * - a second call is rejected;
     * - idle clients are closed at once;
     * - the promise settles once no client is in use or still connecting.
     */
    readonly end = vi.fn((): Promise<void> => {
      if (this.ending) {
        return Promise.reject(new Error('Called end on pool more than once'));
      }
      this.ending = true;
      for (const client of this.idle.splice(0)) {
        client.destroyed = true;
      }
      if (state.failEnd) {
        return Promise.reject(new Error('fake pool end failure'));
      }
      return new Promise<void>((resolve) => {
        this.endWaiters.push(resolve);
        this.settleEnd();
      });
    });

    settleEnd(): void {
      if (this.ending && this.clients.every((client) => !client.checkedOut && !client.connecting)) {
        for (const resolve of this.endWaiters.splice(0)) {
          resolve();
        }
      }
    }

    constructor(config: Record<string, unknown>) {
      this.config = config;
      state.pools.push(this);
    }
  }

  return { state, ok, defaultResponder, FakeClient, FakePool };
});

vi.mock('pg', () => ({ Pool: fake.FakePool, default: { Pool: fake.FakePool } }));

type TestClient = InstanceType<typeof fake.FakeClient>;
type TestPool = InstanceType<typeof fake.FakePool>;
type Responder = typeof fake.state.respond;

// ---------------------------------------------------------------------------
// Fabricated values
// ---------------------------------------------------------------------------

const APP_DB_USER = 'fake_app_user';
const APP_DB_PASSWORD = 'FAKE-db-password-unit-test';
const PLATFORM_DB_USER = 'fake_platform_user';
const PLATFORM_DB_PASSWORD = 'FAKE-platform-password';
const SECRET_PARAMETER = 'FAKE-secret-parameter-value';
const EMAIL = 'fake.user@example.test';
const CONTEXT = { organizationId: 'FAKE_ORG_A', userId: '4242' } as const;

const SET_CONTEXT_SQL =
  "SELECT pg_catalog.set_config('app.current_organization_id', $1, true), " +
  "pg_catalog.set_config('app.current_user_id', $2, true)";
const NOT_COMMITTED_MESSAGE = 'The database transaction was not committed; no changes were saved.';
const CONNECTION_ERROR_LOG = 'PostgreSQL connection error during transaction; connection will be discarded';
const ROLLBACK_FAILED_LOG = 'PostgreSQL rollback failed; connection discarded';
const POOL_CLOSE_FAILED_LOG = 'PostgreSQL pool could not be closed';
const IDENTITY_FAILED_LOG = 'PostgreSQL login identity check failed; pool disabled until restart';
const UNAVAILABLE = { name: 'DatabaseUnavailableError' } as const;

/**
 * A fabricated identity-check row for a correctly configured application login (see
 * src/database/login-identity.ts). Tests change single columns to simulate misconfigured roles.
 */
const GOOD_APP_IDENTITY: Readonly<Record<string, unknown>> = {
  session_user_name: APP_DB_USER,
  current_user_is_session_user: true,
  can_login: true,
  superuser: false,
  bypassrls: false,
  createrole: false,
  createdb: false,
  replication: false,
  app_group_exists: true,
  platform_group_exists: true,
  inherits_app_group: true,
  member_of_app_group: true,
  inherits_platform_group: false,
  member_of_platform_group: false,
  reaches_privileged_role: false,
  holds_admin_option: false,
  owns_database: false,
  owns_schema: false,
  owns_relation: false,
  owns_function: false,
  lookup_function_exists: true,
  can_execute_lookup: true,
  can_grant_lookup: false,
  has_direct_grants: false,
  can_create_objects: false,
  can_delete: false,
  can_truncate: false,
};

const identityResult = (row: Readonly<Record<string, unknown>>): Promise<FakeQueryResult> =>
  Promise.resolve({ command: 'SELECT', rows: [row], rowCount: 1 });

const SENSITIVE_VALUES = [
  SECRET_PARAMETER,
  APP_DB_PASSWORD,
  APP_DB_USER,
  PLATFORM_DB_PASSWORD,
  EMAIL,
  'postgres://',
  'INSERT INTO',
  'Key (email)',
];

type Connection = typeof import('../../src/database/connection.js');
type QueryInterface = import('../../src/database/connection.js').TransactionQueryClient;
type LoggerModule = typeof import('../../src/common/logger.js');
let connection: Connection;
let loggerModule: LoggerModule;
let poolsCreatedByImport = -1;

beforeAll(() => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0001',
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: APP_DB_USER,
    DB_APP_PASSWORD: APP_DB_PASSWORD,
    S3_BUCKET: 'fake-bucket',
    S3_ENDPOINT: '',
    S3_ACCESS_KEY: '',
    S3_SECRET_KEY: '',
    DB_PLATFORM_USER: PLATFORM_DB_USER,
    DB_PLATFORM_PASSWORD: PLATFORM_DB_PASSWORD,
    REDIS_PASSWORD: '',
  };
  for (const [name, value] of Object.entries(fabricatedEnvironment)) {
    vi.stubEnv(name, value);
  }
});

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

beforeEach(async () => {
  // A fresh module graph for every test. Closing the pools is terminal (G5), so each test
  // needs its own connection module in the OPEN state, and the logger it uses.
  vi.resetModules();
  fake.state.respond = fake.defaultResponder;
  fake.state.identity = () => identityResult(GOOD_APP_IDENTITY);
  fake.state.failEnd = false;
  const poolsBeforeImport = fake.state.pools.length;
  connection = await import('../../src/database/connection.js');
  loggerModule = await import('../../src/common/logger.js');
  poolsCreatedByImport = fake.state.pools.length - poolsBeforeImport;
  for (const method of LOG_METHODS) {
    vi.spyOn(loggerModule.logger, method);
  }
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const respond = (responder: Responder): void => {
  fake.state.respond = responder;
};

const commandResult = (command: string | null): Promise<FakeQueryResult> =>
  Promise.resolve({ command, rows: [], rowCount: 0 });

function latestPool(): TestPool {
  const pool = fake.state.pools.at(-1);
  if (pool === undefined) {
    throw new Error('no pool was created');
  }
  return pool;
}

function clientAt(pool: TestPool, index: number): TestClient {
  const client = pool.clients[index];
  if (client === undefined) {
    throw new Error(`no client at index ${String(index)}`);
  }
  return client;
}

/** The single client of the latest pool. */
function onlyClient(): TestClient {
  const pool = latestPool();
  expect(pool.clients).toHaveLength(1);
  return clientAt(pool, 0);
}

/** The most recently created client of the latest pool. */
function latestClient(): TestClient {
  const client = latestPool().clients.at(-1);
  if (client === undefined) {
    throw new Error('no client was created');
  }
  return client;
}

const sentSql = (client: TestClient): string[] => client.sent.map((statement) => statement.sql);

function requireDefined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('expected a value to have been set');
  }
  return value;
}

/** Captures the error thrown by a promise. */
async function caught(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof Error) {
      return error;
    }
    throw new Error('non-Error thrown');
  }
  throw new Error('expected a rejection');
}

/** A fabricated pg-style error whose message and fields carry sensitive-looking values. */
function sensitiveError(name: string, code?: string): Error {
  const error = new Error(
    `failed: INSERT INTO users (email) VALUES ('${SECRET_PARAMETER}') for ${EMAIL} ` +
      `postgres://${APP_DB_USER}:${APP_DB_PASSWORD}@db/fake_db_name`,
  ) as Error & Record<string, unknown>;
  error.name = name;
  if (code !== undefined) {
    error['code'] = code;
  }
  error['detail'] = `Key (email)=(${EMAIL})`;
  return error;
}

const errorLogs = (): unknown[][] => vi.mocked(loggerModule.logger.error).mock.calls as unknown[][];

const logFields = (type: string): Record<string, unknown> => ({ pool: 'app', error: { type } });

/** Only logger.error was used, only with fixed messages and error types, and nothing sensitive. */
function expectOnlySafeLogging(): void {
  for (const method of LOG_METHODS) {
    if (method !== 'error') {
      expect(loggerModule.logger[method]).not.toHaveBeenCalled();
    }
  }
  for (const method of CONSOLE_METHODS) {
    expect(console[method]).not.toHaveBeenCalled();
  }
  for (const call of errorLogs()) {
    expect(call).toHaveLength(2);
    expect([CONNECTION_ERROR_LOG, ROLLBACK_FAILED_LOG, POOL_CLOSE_FAILED_LOG, IDENTITY_FAILED_LOG]).toContain(call[1]);
    if (call[1] === IDENTITY_FAILED_LOG) {
      // Identity failures log the pool and fixed check codes only.
      expect(call[0]).toEqual({ pool: 'app', checks: expect.any(Array) });
      for (const check of (call[0] as { checks: unknown[] }).checks) {
        expect(check).toMatch(/^[a-z_]{1,64}$/);
      }
    } else {
      expect(call[0]).toEqual({ pool: 'app', error: { type: expect.stringMatching(/^[A-Za-z0-9_]{1,64}$/) } });
    }
  }
  const text = JSON.stringify(LOG_METHODS.map((method) => vi.mocked(loggerModule.logger[method]).mock.calls));
  for (const value of SENSITIVE_VALUES) {
    expect(text).not.toContain(value);
  }
}

// ---------------------------------------------------------------------------
// Normal transaction
// ---------------------------------------------------------------------------

describe('normal transaction', () => {
  it('acquires a client, runs BEGIN, the transaction-local context, the callback and COMMIT, and returns the result', async () => {
    const result = await connection.withTenantTransaction(CONTEXT, async (client) => {
      await client.query('SELECT 1 AS fake_work', ['fake-param']);
      return { saved: true };
    });

    expect(result).toEqual({ saved: true });
    expect(latestPool().connect).toHaveBeenCalledTimes(1);
    const client = onlyClient();
    expect(client.sent).toEqual([
      { sql: 'BEGIN', params: undefined },
      { sql: SET_CONTEXT_SQL, params: ['FAKE_ORG_A', '4242'] },
      { sql: 'SELECT 1 AS fake_work', params: ['fake-param'] },
      { sql: 'COMMIT', params: undefined },
    ]);
    // set_config(name, value, true): both settings are transaction-local.
    expect(SET_CONTEXT_SQL.match(/, true\)/g)).toHaveLength(2);
    expect(client.release.mock.calls).toEqual([[false]]);
    expect(client.destroyed).toBe(false);
    expect(errorLogs()).toEqual([]);
  });

  it('returns a healthy client to the pool once per transaction and reuses it without accumulating listeners', async () => {
    for (const run of [1, 2, 3]) {
      await expect(connection.withTenantTransaction(CONTEXT, async () => run)).resolves.toBe(run);
    }

    expect(latestPool().connect).toHaveBeenCalledTimes(3);
    const client = onlyClient(); // the same client served all three transactions
    expect(client.release.mock.calls).toEqual([[false], [false], [false]]);
    expect(client.errorListenersAtRelease).toEqual([0, 0, 0]);
    expect(client.listenerCount('error')).toBe(1); // only the pool's own listener
    expect(client.destroyed).toBe(false);
  });

  it('listens for client errors from before BEGIN until just before release, and leaves no listener behind', async () => {
    const listenersDuringBegin: number[] = [];
    respond((client, sql) => {
      if (sql === 'BEGIN') {
        listenersDuringBegin.push(client.listenerCount('error'));
      }
      return fake.ok(sql);
    });
    let listenersDuringWork = -1;
    let poolListenerAttachedDuringWork = true;

    await connection.withTenantTransaction(CONTEXT, async () => {
      const client = onlyClient();
      listenersDuringWork = client.listenerCount('error');
      poolListenerAttachedDuringWork = client.listeners('error').includes(client.poolIdleListener);
      return 'done';
    });

    const client = onlyClient();
    expect(listenersDuringBegin).toEqual([1]); // the helper's listener, attached before BEGIN
    expect(listenersDuringWork).toBe(1);
    expect(poolListenerAttachedDuringWork).toBe(false); // pg-pool removes its own on checkout
    expect(client.errorListenersAtRelease).toEqual([0]); // the helper's listener is gone at release
    expect(client.listenerCount('error')).toBe(1);
    expect(client.listeners('error')).toContain(client.poolIdleListener);
  });
});

// ---------------------------------------------------------------------------
// G1: COMMIT answered with ROLLBACK
// ---------------------------------------------------------------------------

describe('G1: a COMMIT that PostgreSQL turns into ROLLBACK', () => {
  it('rejects with TransactionNotCommittedError when the callback swallowed a query error, without returning its result', async () => {
    respond((_client, sql) => {
      if (sql.startsWith('INSERT')) {
        return Promise.reject(sensitiveError('DatabaseError', '23505'));
      }
      if (sql === 'COMMIT') {
        return commandResult('ROLLBACK'); // PostgreSQL's answer to COMMIT in a failed transaction
      }
      return fake.ok(sql);
    });
    let callbackFinished = false;

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        try {
          await client.query('INSERT INTO fake_items (name) VALUES ($1)', [SECRET_PARAMETER]);
        } catch {
          // The G1 pattern: the query error is caught and the callback carries on. The fake
          // leaves the status at 'T' here, so this checks the COMMIT-tag guard on its own; the
          // realistic 'E' status is covered by the G6 tests.
        }
        callbackFinished = true;
        return 'must-not-be-returned';
      }),
    );

    expect(callbackFinished).toBe(true);
    expect(error.name).toBe('TransactionNotCommittedError');
    expect(error.message).toBe(NOT_COMMITTED_MESSAGE);
    const client = onlyClient();
    // PostgreSQL already ended the transaction, so no second ROLLBACK is sent.
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'INSERT INTO fake_items (name) VALUES ($1)', 'COMMIT']);
    expect(client.refused).toEqual([]);
    // The connection itself is healthy: it is released once and kept by the pool.
    expect(client.release.mock.calls).toEqual([[false]]);
    expect(client.destroyed).toBe(false);
    expect(errorLogs()).toEqual([]);
  });

  it.each([['SELECT'], [''], [null]] as const)('rejects when COMMIT reports the unexpected command %j', async (command) => {
    respond((_client, sql) => (sql === 'COMMIT' ? commandResult(command) : fake.ok(sql)));

    const error = await caught(connection.withTenantTransaction(CONTEXT, async () => 'must-not-be-returned'));

    expect(error.name).toBe('TransactionNotCommittedError');
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'COMMIT']); // no ROLLBACK after COMMIT
    expect(client.release.mock.calls).toEqual([[false]]);
  });

  it('keeps the client usable: the next transaction reuses it and commits normally', async () => {
    respond((_client, sql) => (sql === 'COMMIT' ? commandResult('ROLLBACK') : fake.ok(sql)));
    await caught(connection.withTenantTransaction(CONTEXT, async () => 'first'));
    respond(fake.defaultResponder);

    await expect(connection.withTenantTransaction(CONTEXT, async () => 'second')).resolves.toBe('second');

    const client = onlyClient();
    expect(client.release.mock.calls).toEqual([[false], [false]]);
    expect(sentSql(client).filter((sql) => sql === 'ROLLBACK')).toEqual([]);
  });

  it('the error carries no SQL, parameters, identifiers, credentials or server details', async () => {
    respond((_client, sql) => {
      if (sql.startsWith('UPDATE')) {
        return Promise.reject(sensitiveError('DatabaseError', '23505'));
      }
      return sql === 'COMMIT' ? commandResult('ROLLBACK') : fake.ok(sql);
    });

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        await client.query('UPDATE fake_items SET name = $1', [SECRET_PARAMETER]).catch(() => undefined);
        return SECRET_PARAMETER;
      }),
    );

    expect(error.name).toBe('TransactionNotCommittedError');
    expect(Object.keys(error)).toEqual(['name']);
    expect(error.cause).toBeUndefined();
    const text = `${error.message} ${String(error)} ${JSON.stringify(error)}`;
    for (const value of [...SENSITIVE_VALUES, 'UPDATE', 'fake_items', 'FAKE_ORG_A', '4242', '23505']) {
      expect(text).not.toContain(value);
    }
    for (const value of SENSITIVE_VALUES) {
      expect(String(error.stack)).not.toContain(value);
    }
  });
});

// ---------------------------------------------------------------------------
// G2: errors emitted by the checked-out client
// ---------------------------------------------------------------------------

describe('G2: client error events while the client is checked out', () => {
  it('handles an error event while the callback runs: no uncaught exception, no COMMIT, client discarded', async () => {
    const connectionError = sensitiveError('DatabaseError', '57P01');
    let handled: boolean | undefined;

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        // Emitted with no query running, as pg does when the server ends the session (for
        // example idle_in_transaction_session_timeout). An unhandled 'error' event throws.
        handled = onlyClient().failConnection(connectionError);
        return 'must-not-be-returned';
      }),
    );

    expect(handled).toBe(true);
    expect(error.name).toBe('TransactionNotCommittedError');
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL]); // COMMIT never sent
    expect(client.refused).toEqual([]); // and no ROLLBACK attempted on the dead connection
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
    expect(client.poolIdleListener).not.toHaveBeenCalled();
    expect(errorLogs()).toEqual([[logFields('DatabaseError'), CONNECTION_ERROR_LOG]]);
  });

  it('a callback that swallows the connection failure and returns normally still fails (no false success)', async () => {
    const connectionError = sensitiveError('DatabaseError', '57P01');
    respond((client, sql) => {
      if (sql.startsWith('UPDATE')) {
        client.failConnection(connectionError);
        return Promise.reject(connectionError);
      }
      return fake.ok(sql);
    });

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        await client.query('UPDATE fake_items SET name = $1', ['x']).catch(() => undefined);
        await client.query('SELECT 2').catch(() => undefined); // refused: the connection is gone
        return 'must-not-be-returned';
      }),
    );

    expect(error.name).toBe('TransactionNotCommittedError');
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'UPDATE fake_items SET name = $1']);
    expect(client.refused).toEqual(['SELECT 2']); // the helper attempted neither COMMIT nor ROLLBACK
    expect(client.release.mock.calls).toEqual([[true]]);
  });

  it('a connection failure during a callback query rethrows that original error and discards the client without ROLLBACK', async () => {
    const connectionError = sensitiveError('DatabaseError', '57P01');
    respond((client, sql) => {
      if (sql.startsWith('UPDATE')) {
        client.failConnection(connectionError); // pg emits first, then rejects the query
        return Promise.reject(connectionError);
      }
      return fake.ok(sql);
    });

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        await client.query('UPDATE fake_items SET name = $1', ['x']);
        return 'unreachable';
      }),
    );

    expect(error).toBe(connectionError);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'UPDATE fake_items SET name = $1']);
    expect(client.refused).toEqual([]);
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
    expect(errorLogs()).toEqual([[logFields('DatabaseError'), CONNECTION_ERROR_LOG]]);
  });

  it('a connection failure during BEGIN rethrows the original error and discards the client', async () => {
    const connectionError = sensitiveError('Error');
    respond((client, sql) => {
      if (sql === 'BEGIN') {
        client.failConnection(connectionError);
        return Promise.reject(connectionError);
      }
      return fake.ok(sql);
    });
    const work = vi.fn(async () => 'unreachable');

    const error = await caught(connection.withTenantTransaction(CONTEXT, work));

    expect(error).toBe(connectionError);
    expect(work).not.toHaveBeenCalled();
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN']);
    expect(client.refused).toEqual([]);
    expect(client.release.mock.calls).toEqual([[true]]);
  });

  it('a connection failure while COMMIT is in flight rethrows the original error, without ROLLBACK, releasing once', async () => {
    const connectionError = sensitiveError('Error');
    respond((client, sql) => {
      if (sql === 'COMMIT') {
        client.failConnection(connectionError);
        return Promise.reject(connectionError);
      }
      return fake.ok(sql);
    });

    const error = await caught(connection.withTenantTransaction(CONTEXT, async () => 'unknown-outcome'));

    expect(error).toBe(connectionError);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'COMMIT']);
    expect(client.refused).toEqual([]);
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
  });

  it('a connection failure right after a confirmed COMMIT returns the committed result but still discards the client', async () => {
    const connectionError = sensitiveError('DatabaseError', '57P01');
    respond((client, sql) => {
      if (sql === 'COMMIT') {
        const committed = commandResult('COMMIT');
        client.failConnection(connectionError); // arrives before the helper resumes
        return committed;
      }
      return fake.ok(sql);
    });

    await expect(connection.withTenantTransaction(CONTEXT, async () => 'committed')).resolves.toBe('committed');

    const client = onlyClient();
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
    expect(client.poolIdleListener).not.toHaveBeenCalled();
    expect(errorLogs()).toEqual([[logFields('DatabaseError'), CONNECTION_ERROR_LOG]]);
  });

  it('a connection failure during ROLLBACK preserves the callback error and discards the client once', async () => {
    const callbackError = new Error('fake callback failure');
    const connectionError = sensitiveError('DatabaseError', '57P01');
    respond((client, sql) => {
      if (sql === 'ROLLBACK') {
        client.failConnection(connectionError);
        return Promise.reject(connectionError);
      }
      return fake.ok(sql);
    });

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'ROLLBACK']);
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(errorLogs()).toEqual([
      [logFields('DatabaseError'), CONNECTION_ERROR_LOG],
      [logFields('DatabaseError'), ROLLBACK_FAILED_LOG],
    ]);
  });

  it('never reuses a discarded client: the next transaction runs on a new client', async () => {
    await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        onlyClient().failConnection(sensitiveError('Error'));
        return 'first';
      }),
    );
    const pool = latestPool();
    const first = clientAt(pool, 0);
    const sentByFirst = first.sent.length;

    await expect(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        await client.query('SELECT 3');
        return 'second';
      }),
    ).resolves.toBe('second');

    expect(pool.clients).toHaveLength(2);
    const second = clientAt(pool, 1);
    expect(second).not.toBe(first);
    expect(first.destroyed).toBe(true);
    expect(first.sent).toHaveLength(sentByFirst); // nothing more was sent on the discarded client
    expect(first.refused).toEqual([]);
    expect(sentSql(second)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT 3', 'COMMIT']);
    expect(second.release.mock.calls).toEqual([[false]]);
  });

  it("after release, error events reach the pool's own listener, not the helper", async () => {
    await connection.withTenantTransaction(CONTEXT, async () => 'done');
    const client = onlyClient();

    expect(client.failConnection(sensitiveError('Error'))).toBe(true);

    expect(client.poolIdleListener).toHaveBeenCalledTimes(1);
    expect(errorLogs()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// G6: the callback receives a restricted, short-lived query interface
// ---------------------------------------------------------------------------

/** Members of the pooled client, the pool or an EventEmitter that a callback must never get. */
const FORBIDDEN_MEMBERS = [
  'release',
  'end',
  'connect',
  'on',
  'once',
  'off',
  'emit',
  'addListener',
  'removeListener',
  'removeAllListeners',
  'listeners',
  'getTransactionStatus',
  'pool',
  'client',
  'connection',
] as const;

describe('G6: restricted callback interface', () => {
  it('gives the callback a frozen object whose only member is query, never the pooled client', async () => {
    let received: unknown;
    await connection.withTenantTransaction(CONTEXT, async (client) => {
      received = client;
      return 'done';
    });

    const pooled = onlyClient();
    expect(received).not.toBe(pooled);
    const facade = received as Record<string, unknown>;
    expect(Reflect.ownKeys(facade)).toEqual(['query']);
    expect(typeof facade['query']).toBe('function');
    expect(Object.isFrozen(facade)).toBe(true);
    for (const member of FORBIDDEN_MEMBERS) {
      expect(member in facade).toBe(false);
    }
    expect(() => {
      facade['release'] = () => undefined;
    }).toThrow(TypeError);
    expect(() => {
      facade['query'] = () => undefined;
    }).toThrow(TypeError);
  });

  it('sets the tenant context with schema-qualified, transaction-local set_config', async () => {
    await connection.withTenantTransaction(CONTEXT, async () => 'done');

    expect(onlyClient().sent[1]).toEqual({ sql: SET_CONTEXT_SQL, params: ['FAKE_ORG_A', '4242'] });
    expect(SET_CONTEXT_SQL.match(/pg_catalog\.set_config\('app\.current_(organization|user)_id', \$[12], true\)/g)).toHaveLength(2);
  });

  it('runs parameterized queries on the transaction client, with a copy of the values', async () => {
    respond((_client, sql) =>
      sql.startsWith('SELECT $1')
        ? Promise.resolve({ command: 'SELECT', rows: [{ value: 'fake' }], rowCount: 1 })
        : fake.ok(sql),
    );
    const values: unknown[] = ['fake-value'];

    const rows = await connection.withTenantTransaction(CONTEXT, async (client) => {
      const pending = client.query('SELECT $1::text AS value', values);
      values.push('changed-after-the-call');
      return (await pending).rows;
    });

    expect(rows).toEqual([{ value: 'fake' }]);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT $1::text AS value', 'COMMIT']);
    expect(client.sent[2]?.params).toEqual(['fake-value']);
    expect(client.sent[2]?.params).not.toBe(values);
  });

  it('accepts only SQL text and an optional array of values; other argument shapes never reach the client', async () => {
    const attempts: unknown[][] = [
      [{ text: 'SELECT 1', name: 'fake_named_statement' }],
      ['SELECT 1', () => undefined],
      ['SELECT 1', 'not-an-array'],
    ];
    const outcomes: unknown[] = [];

    await connection.withTenantTransaction(CONTEXT, async (client) => {
      const untyped = client.query as unknown as (...args: unknown[]) => Promise<unknown>;
      for (const args of attempts) {
        outcomes.push(await untyped(...args).catch((error: unknown) => error));
      }
      return 'done';
    });

    expect(outcomes).toHaveLength(attempts.length);
    for (const outcome of outcomes) {
      expect(outcome).toBeInstanceOf(TypeError);
    }
    expect(sentSql(onlyClient())).toEqual(['BEGIN', SET_CONTEXT_SQL, 'COMMIT']);
  });

  it('runs concurrent queries from one callback and commits only after all of them have finished', async () => {
    const commands = await connection.withTenantTransaction(CONTEXT, async (client) => {
      const results = await Promise.all([client.query('SELECT 1 AS first'), client.query('SELECT 2 AS second')]);
      return results.map((result) => result.command);
    });

    expect(commands).toEqual(['SELECT', 'SELECT']);
    expect(sentSql(onlyClient())).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT 1 AS first', 'SELECT 2 AS second', 'COMMIT']);
  });

  it('refuses every query through a kept reference once the callback has returned; nothing reaches the client', async () => {
    let kept: QueryInterface | undefined;
    await connection.withTenantTransaction(CONTEXT, async (client) => {
      kept = client;
      await client.query('SELECT 1 AS inside');
      return 'done';
    });
    const pooled = onlyClient();
    const callsBefore = pooled.query.mock.calls.length;

    const errors = [
      await caught(requireDefined(kept).query('SELECT 1 AS stale', [SECRET_PARAMETER])),
      await caught(requireDefined(kept).query('SELECT 2 AS stale')),
    ];

    for (const error of errors) {
      expect(error.name).toBe('InactiveTransactionClientError');
      const text = `${error.message} ${String(error)} ${JSON.stringify(error)}`;
      expect(text).not.toContain('stale');
      expect(text).not.toContain(SECRET_PARAMETER);
    }
    expect(pooled.query.mock.calls.length).toBe(callsBefore);
    expect(pooled.refused).toEqual([]);
  });

  it('also refuses a kept reference after the callback has thrown', async () => {
    let kept: QueryInterface | undefined;
    const callbackError = new Error('fake callback failure');
    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        kept = client;
        throw callbackError;
      }),
    );
    expect(error).toBe(callbackError);
    const pooled = onlyClient();
    const callsBefore = pooled.query.mock.calls.length;

    const stale = await caught(requireDefined(kept).query('SELECT 1'));

    expect(stale.name).toBe('InactiveTransactionClientError');
    expect(pooled.query.mock.calls.length).toBe(callsBefore);
  });

  it("a kept reference cannot run inside another tenant's later transaction on the same pooled connection", async () => {
    let kept: QueryInterface | undefined;
    await connection.withTenantTransaction(CONTEXT, async (client) => {
      kept = client;
      return 'tenant A';
    });
    const pooled = onlyClient();
    let stale: unknown;

    await connection.withTenantTransaction({ organizationId: 'FAKE_ORG_B', userId: '4343' }, async (client) => {
      // Tenant B's transaction is open on the same physical connection at this moment.
      stale = await requireDefined(kept)
        .query('SELECT * FROM fake_private_rows')
        .catch((error: unknown) => error);
      await client.query('SELECT 2 AS tenant_b_work');
      return 'tenant B';
    });

    expect(onlyClient()).toBe(pooled); // one physical client served both tenants
    expect(stale).toBeInstanceOf(Error);
    expect((stale as Error).name).toBe('InactiveTransactionClientError');
    expect(sentSql(pooled)).toEqual([
      'BEGIN',
      SET_CONTEXT_SQL,
      'COMMIT',
      'BEGIN',
      SET_CONTEXT_SQL,
      'SELECT 2 AS tenant_b_work',
      'COMMIT',
    ]);
    expect(pooled.sent[4]).toEqual({ sql: SET_CONTEXT_SQL, params: ['FAKE_ORG_B', '4343'] });
    expect(pooled.release.mock.calls).toEqual([[false], [false]]);
  });
});

describe('G6: transaction status checked before COMMIT', () => {
  it("status 'T': COMMIT is sent and the result is returned", async () => {
    let statusAtReturn: unknown;
    const result = await connection.withTenantTransaction(CONTEXT, async (client) => {
      await client.query('UPDATE fake_items SET name = $1', ['x']);
      statusAtReturn = onlyClient().getTransactionStatus();
      return 'committed';
    });

    expect(statusAtReturn).toBe('T');
    expect(result).toBe('committed');
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'UPDATE fake_items SET name = $1', 'COMMIT']);
    expect(client.release.mock.calls).toEqual([[false]]);
  });

  it("status 'E' (the callback swallowed a failed statement): no COMMIT; ROLLBACK, then TransactionNotCommittedError", async () => {
    respond((client, sql) => {
      if (sql.startsWith('INSERT')) {
        client.transactionStatus = 'E'; // PostgreSQL marks the transaction block as failed
        return Promise.reject(sensitiveError('DatabaseError', '23505'));
      }
      return fake.ok(sql);
    });

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        await client.query('INSERT INTO fake_items (name) VALUES ($1)', [SECRET_PARAMETER]).catch(() => undefined);
        return 'must-not-be-returned';
      }),
    );

    expect(error.name).toBe('TransactionNotCommittedError');
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'INSERT INTO fake_items (name) VALUES ($1)', 'ROLLBACK']);
    expect(client.release.mock.calls).toEqual([[false]]); // the connection itself is healthy
    expect(client.transactionStatus).toBe('I');
    expect(errorLogs()).toEqual([]);
  });

  it.each(['ROLLBACK', 'COMMIT'])(
    "status 'I' (the callback ran %s itself): no success, no COMMIT or ROLLBACK by the helper, client discarded",
    async (statement) => {
      const error = await caught(
        connection.withTenantTransaction(CONTEXT, async (client) => {
          await client.query('UPDATE fake_items SET name = $1', ['x']);
          await client.query(statement);
          return 'must-not-be-returned';
        }),
      );

      expect(error.name).toBe('TransactionOutcomeUnknownError');
      const client = onlyClient();
      expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'UPDATE fake_items SET name = $1', statement]);
      expect(client.release.mock.calls).toEqual([[true]]);
      expect(client.destroyed).toBe(true);
    },
  );

  it('status null (unknown): no COMMIT or ROLLBACK; the client is discarded', async () => {
    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        onlyClient().transactionStatus = null;
        return 'must-not-be-returned';
      }),
    );

    expect(error.name).toBe('TransactionOutcomeUnknownError');
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL]);
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
  });

  it("a callback that throws in a failed transaction ('E') keeps its original error after a ROLLBACK", async () => {
    const callbackError = new Error('fake callback failure');

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        onlyClient().transactionStatus = 'E';
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'ROLLBACK']);
    expect(client.release.mock.calls).toEqual([[false]]);
  });

  it('a callback that ends the transaction itself and then throws keeps its original error; the client is discarded without a second ROLLBACK', async () => {
    const callbackError = new Error('fake callback failure');

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        await client.query('ROLLBACK');
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'ROLLBACK']); // the callback's own ROLLBACK only
    expect(client.release.mock.calls).toEqual([[true]]);
  });
});

describe('G6: queries still running when the callback finishes', () => {
  // Ordering used below, with no timers: the callback resolves `callbackDone` just before it
  // returns or throws, so the test resumes before the helper looks at the callback's queries.
  // The slow query is released only at that point, and finishing it takes further promise
  // steps, so the helper always finds it still running.

  it('a callback that returns while its query is still running is never committed: the query finishes, then the client is discarded', async () => {
    const slow = Promise.withResolvers<FakeQueryResult>();
    const callbackDone = Promise.withResolvers<void>();
    respond((_client, sql) => (sql === 'SELECT pg_sleep(1)' ? slow.promise : fake.ok(sql)));
    let abandoned: Promise<unknown> | undefined;

    const outcome = caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        abandoned = client.query('SELECT pg_sleep(1)'); // not awaited: breaks the contract
        callbackDone.resolve();
        return 'must-not-be-returned';
      }),
    );
    await callbackDone.promise;
    slow.resolve({ command: 'SELECT', rows: [], rowCount: 0 });

    const error = await outcome;
    expect(error.name).toBe('TransactionOutcomeUnknownError');
    await expect(requireDefined(abandoned)).resolves.toMatchObject({ command: 'SELECT' }); // finished, not cut off
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT pg_sleep(1)']); // no COMMIT, no ROLLBACK
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
  });

  it('the same applies when the still-running query fails', async () => {
    const slow = Promise.withResolvers<FakeQueryResult>();
    const callbackDone = Promise.withResolvers<void>();
    respond((_client, sql) => (sql === 'SELECT pg_sleep(1)' ? slow.promise : fake.ok(sql)));
    let abandoned: Promise<unknown> | undefined;

    const outcome = caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        const pending = client.query('SELECT pg_sleep(1)');
        pending.catch(() => undefined); // the rejection is inspected below
        abandoned = pending;
        callbackDone.resolve();
        return 'must-not-be-returned';
      }),
    );
    await callbackDone.promise;
    slow.reject(sensitiveError('DatabaseError', '57014'));

    const error = await outcome;
    expect(error.name).toBe('TransactionOutcomeUnknownError');
    await expect(requireDefined(abandoned)).rejects.toMatchObject({ code: '57014' });
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT pg_sleep(1)']);
    expect(client.release.mock.calls).toEqual([[true]]);
  });

  it('a callback that throws while its query is still running keeps its original error; the query finishes, then ROLLBACK', async () => {
    const slow = Promise.withResolvers<FakeQueryResult>();
    const callbackDone = Promise.withResolvers<void>();
    respond((_client, sql) => (sql === 'SELECT pg_sleep(1)' ? slow.promise : fake.ok(sql)));
    const callbackError = new Error('fake callback failure');
    let abandoned: Promise<unknown> | undefined;

    const outcome = caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        abandoned = client.query('SELECT pg_sleep(1)');
        callbackDone.resolve();
        throw callbackError;
      }),
    );
    await callbackDone.promise;
    slow.resolve({ command: 'SELECT', rows: [], rowCount: 0 });

    expect(await outcome).toBe(callbackError);
    await expect(requireDefined(abandoned)).resolves.toMatchObject({ command: 'SELECT' });
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT pg_sleep(1)', 'ROLLBACK']);
    expect(client.release.mock.calls).toEqual([[false]]);
  });

  it('a callback that throws while its own ROLLBACK is still running: the helper waits, finds no open transaction and discards the client without a second ROLLBACK', async () => {
    const slowRollback = Promise.withResolvers<FakeQueryResult>();
    const callbackDone = Promise.withResolvers<void>();
    respond((_client, sql) => (sql === 'ROLLBACK' ? slowRollback.promise : fake.ok(sql)));
    const callbackError = new Error('fake callback failure');
    let abandoned: Promise<unknown> | undefined;

    const outcome = caught(
      connection.withTenantTransaction(CONTEXT, async (client) => {
        abandoned = client.query('ROLLBACK'); // not awaited
        callbackDone.resolve();
        throw callbackError;
      }),
    );
    await callbackDone.promise;
    slowRollback.resolve({ command: 'ROLLBACK', rows: [], rowCount: 0 });

    expect(await outcome).toBe(callbackError);
    await expect(requireDefined(abandoned)).resolves.toMatchObject({ command: 'ROLLBACK' });
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'ROLLBACK']); // the callback's own ROLLBACK only
    expect(client.release.mock.calls).toEqual([[true]]);
  });
});

describe('G6: logging and error safety', () => {
  it('G6 failure paths log nothing, and their errors carry no SQL, parameters or identifiers', async () => {
    const errors: Error[] = [];

    let kept: QueryInterface | undefined;
    await connection.withTenantTransaction(CONTEXT, async (client) => {
      kept = client;
      return 'done';
    });
    errors.push(await caught(requireDefined(kept).query('SELECT secret FROM fake_items WHERE id = $1', [SECRET_PARAMETER])));

    // One pool serves every scenario. A discarded client is replaced by a new one, which is
    // always the latest client.
    errors.push(
      await caught(
        connection.withTenantTransaction(CONTEXT, async (client) => {
          await client.query('UPDATE fake_items SET name = $1', [SECRET_PARAMETER]);
          await client.query('COMMIT');
          return SECRET_PARAMETER;
        }),
      ),
    );

    errors.push(
      await caught(
        connection.withTenantTransaction(CONTEXT, async () => {
          latestClient().transactionStatus = null;
          return SECRET_PARAMETER;
        }),
      ),
    );

    respond((client, sql) => {
      if (sql.startsWith('INSERT')) {
        client.transactionStatus = 'E';
        return Promise.reject(sensitiveError('DatabaseError', '23505'));
      }
      return fake.ok(sql);
    });
    errors.push(
      await caught(
        connection.withTenantTransaction(CONTEXT, async (client) => {
          await client.query('INSERT INTO fake_items (name) VALUES ($1)', [SECRET_PARAMETER]).catch(() => undefined);
          return SECRET_PARAMETER;
        }),
      ),
    );

    expect(errors.map((error) => error.name)).toEqual([
      'InactiveTransactionClientError',
      'TransactionOutcomeUnknownError',
      'TransactionOutcomeUnknownError',
      'TransactionNotCommittedError',
    ]);
    for (const error of errors) {
      expect(Object.keys(error)).toEqual(['name']);
      expect(error.cause).toBeUndefined();
      const text = `${error.message} ${String(error)} ${JSON.stringify(error)}`;
      for (const value of [...SENSITIVE_VALUES, 'fake_items', 'FAKE_ORG_A', '4242']) {
        expect(text).not.toContain(value);
      }
    }
    expect(errorLogs()).toEqual([]);
    expectOnlySafeLogging();
  });
});

// ---------------------------------------------------------------------------
// Existing failure paths (unchanged behaviour)
// ---------------------------------------------------------------------------

describe('existing failure paths', () => {
  it('callback throws: ROLLBACK is sent, the original error is rethrown and the healthy client is kept', async () => {
    const callbackError = new Error('fake callback failure');

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'ROLLBACK']);
    expect(client.release.mock.calls).toEqual([[false]]);
    expect(client.destroyed).toBe(false);
    expect(errorLogs()).toEqual([]);
  });

  it.each([
    ['BEGIN', 'BEGIN'],
    ['the tenant context statement', SET_CONTEXT_SQL],
  ])('%s fails: ROLLBACK is attempted and the original error is rethrown', async (_label, failing) => {
    const statementError = sensitiveError('DatabaseError', '57014');
    respond((_client, sql) => (sql === failing ? Promise.reject(statementError) : fake.ok(sql)));
    const work = vi.fn(async () => 'unreachable');

    const error = await caught(connection.withTenantTransaction(CONTEXT, work));

    expect(error).toBe(statementError);
    expect(work).not.toHaveBeenCalled();
    const client = onlyClient();
    expect(sentSql(client).at(-1)).toBe('ROLLBACK');
    expect(client.release.mock.calls).toEqual([[false]]);
  });

  it('ROLLBACK fails: the client is discarded and the original error is preserved', async () => {
    const callbackError = sensitiveError('DatabaseError', '23503');
    respond((_client, sql) =>
      sql === 'ROLLBACK' ? Promise.reject(sensitiveError('DatabaseError', 'XX000')) : fake.ok(sql),
    );

    const error = await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        throw callbackError;
      }),
    );

    expect(error).toBe(callbackError);
    const client = onlyClient();
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(client.destroyed).toBe(true);
    expect(errorLogs()).toEqual([[logFields('DatabaseError'), ROLLBACK_FAILED_LOG]]);
  });

  it('rejects an invalid tenant context before creating a pool', async () => {
    const poolsBefore = fake.state.pools.length;

    await expect(
      connection.withTenantTransaction({ organizationId: '', userId: '4242' }, async () => 'unreachable'),
    ).rejects.toBeInstanceOf(connection.TenantContextError);

    expect(fake.state.pools).toHaveLength(poolsBefore);
  });

  it('rejects every invalid tenant context before acquiring a client', async () => {
    await connection.withTenantTransaction(CONTEXT, async () => 'valid');
    const pool = latestPool();
    const poolsBefore = fake.state.pools.length;
    const invalidContexts: unknown[] = [
      { organizationId: '', userId: '4242' },
      { organizationId: ' FAKE_ORG_A', userId: '4242' },
      { organizationId: 'FAKE_ORG_A ', userId: '4242' },
      { organizationId: 'O'.repeat(51), userId: '4242' },
      { organizationId: 42, userId: '4242' },
      { organizationId: undefined, userId: '4242' },
      // G7: shared tenant identifier rules.
      { organizationId: 'FAKE\u0000ORG', userId: '4242' },
      { organizationId: 'FAKE\tORG', userId: '4242' },
      { organizationId: 'FAKE\nORG', userId: '4242' },
      { organizationId: 'FAKE\u007FORG', userId: '4242' },
      { organizationId: 'FAKE\u0085ORG', userId: '4242' },
      { organizationId: 'FAKE\u009FORG', userId: '4242' },
      { organizationId: 'FAKE\uD800ORG', userId: '4242' },
      { organizationId: 'FAKE_ORG_A', userId: '' },
      { organizationId: 'FAKE_ORG_A', userId: '0' },
      { organizationId: 'FAKE_ORG_A', userId: '-1' },
      { organizationId: 'FAKE_ORG_A', userId: '042' },
      { organizationId: 'FAKE_ORG_A', userId: '1.5' },
      { organizationId: 'FAKE_ORG_A', userId: ' 4242' },
      { organizationId: 'FAKE_ORG_A', userId: '9223372036854775808' },
      { organizationId: 'FAKE_ORG_A', userId: 4242 },
      { organizationId: 'FAKE_ORG_A', userId: undefined },
    ];

    for (const context of invalidContexts) {
      const work = vi.fn(async () => 'unreachable');
      await expect(connection.withTenantTransaction(context as never, work)).rejects.toBeInstanceOf(
        connection.TenantContextError,
      );
      expect(work).not.toHaveBeenCalled();
    }

    expect(pool.connect).toHaveBeenCalledTimes(1); // only the valid transaction
    expect(fake.state.pools).toHaveLength(poolsBefore);
  });

  it('G7: accepts organization ids with non-ASCII letters', async () => {
    const context = { organizationId: 'ÖRG_東京', userId: '4242' };

    await expect(connection.withTenantTransaction(context, async () => 'ok')).resolves.toBe('ok');

    expect(onlyClient().sent[1]).toEqual({ sql: SET_CONTEXT_SQL, params: ['ÖRG_東京', '4242'] });
  });

  it('accepts the longest organization id and the largest BIGINT user id', async () => {
    const context = { organizationId: 'O'.repeat(50), userId: '9223372036854775807' };

    await expect(connection.withTenantTransaction(context, async () => 'ok')).resolves.toBe('ok');

    expect(onlyClient().sent[1]).toEqual({ sql: SET_CONTEXT_SQL, params: ['O'.repeat(50), '9223372036854775807'] });
  });

  it('logs only fixed messages with error types: no SQL, parameters, credentials or error messages', async () => {
    // Callback failure followed by a failing ROLLBACK.
    respond((_client, sql) =>
      sql === 'ROLLBACK' ? Promise.reject(sensitiveError('DatabaseError', 'XX000')) : fake.ok(sql),
    );
    await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        throw sensitiveError('DatabaseError', '23505');
      }),
    );

    // Connection failure while the callback runs (on the client that replaced the discarded one).
    respond(fake.defaultResponder);
    await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        latestClient().failConnection(sensitiveError('DatabaseError', '57P01'));
        return SECRET_PARAMETER;
      }),
    );

    // G1: COMMIT answered with ROLLBACK.
    respond((_client, sql) => (sql === 'COMMIT' ? commandResult('ROLLBACK') : fake.ok(sql)));
    await caught(connection.withTenantTransaction(CONTEXT, async () => SECRET_PARAMETER));

    expect(errorLogs()).toEqual([
      [logFields('DatabaseError'), ROLLBACK_FAILED_LOG],
      [logFields('DatabaseError'), CONNECTION_ERROR_LOG],
    ]);
    expectOnlySafeLogging();
  });
});

// ---------------------------------------------------------------------------
// Pool and module boundaries (unchanged behaviour)
// ---------------------------------------------------------------------------

describe('pool and module boundaries', () => {
  it('creates no pool on import, then exactly one application pool, with the application login only', async () => {
    expect(poolsCreatedByImport).toBe(0);
    const poolsBefore = fake.state.pools.length;

    await connection.withTenantTransaction(CONTEXT, async () => 'one');
    await connection.withTenantTransaction(CONTEXT, async () => 'two');

    expect(fake.state.pools).toHaveLength(poolsBefore + 1);
    const pool = latestPool();
    expect(pool.config).toMatchObject({
      user: APP_DB_USER,
      password: APP_DB_PASSWORD,
      application_name: 'ai-call-api',
      max: 10,
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    expect(fake.state.pools.some((created) => created.config['user'] === PLATFORM_DB_USER)).toBe(false);
    expect(pool.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(pool.query).not.toHaveBeenCalled(); // transactions use a dedicated client
  });

  it('keeps the public exports to the approved set: no pool, no general query helper, no new error class', () => {
    // withOrganizationSetupTransaction: owner-approved C4 helper (P4-D), one allowed caller
    // (tests/unit/provisioning-import-boundary.test.ts).
    expect(Object.keys(connection).sort()).toEqual([
      'DatabaseConfigurationError',
      'PlatformActorRejectedError',
      'PlatformDatabaseNotConfiguredError',
      'PlatformIdentityRejectedError',
      'TenantContextError',
      'closeDatabasePools',
      'platformActorFromVerifiedUserId',
      'queryLoginAccountRows',
      'withOrganizationSetupTransaction',
      'withPlatformActorTransaction',
      'withPlatformTransaction',
      'withTenantTransaction',
    ]);
  });

});

// ---------------------------------------------------------------------------
// C4: one-time organization setup transaction (organization context only, no user yet)
// ---------------------------------------------------------------------------

describe('C4: withOrganizationSetupTransaction', () => {
  const SET_ORGANIZATION_SETUP_CONTEXT_SQL =
    "SELECT pg_catalog.set_config('app.current_organization_id', $1, true), " +
    "pg_catalog.set_config('app.current_user_id', '', true)";

  it('runs BEGIN, the organization-only context, the callback and COMMIT, and returns the result', async () => {
    const result = await connection.withOrganizationSetupTransaction('FAKE_ORG_A', async (client) => {
      await client.query('SELECT 1 AS fake_setup_work', ['fake-param']);
      return { created: true };
    });

    expect(result).toEqual({ created: true });
    const client = onlyClient();
    expect(client.sent).toEqual([
      { sql: 'BEGIN', params: undefined },
      { sql: SET_ORGANIZATION_SETUP_CONTEXT_SQL, params: ['FAKE_ORG_A'] },
      { sql: 'SELECT 1 AS fake_setup_work', params: ['fake-param'] },
      { sql: 'COMMIT', params: undefined },
    ]);
    expect(client.release.mock.calls).toEqual([[false]]);
    expect(errorLogs()).toEqual([]);
  });

  it('sets the organization and clears the user id, both transaction-local and schema-qualified', () => {
    expect(SET_ORGANIZATION_SETUP_CONTEXT_SQL.match(/pg_catalog\.set_config\(/g)).toHaveLength(2);
    expect(SET_ORGANIZATION_SETUP_CONTEXT_SQL.match(/, true\)/g)).toHaveLength(2);
    expect(SET_ORGANIZATION_SETUP_CONTEXT_SQL).toContain("'app.current_user_id', ''");
  });

  it('uses the same application pool and login as withTenantTransaction', async () => {
    const poolsBefore = fake.state.pools.length;

    await connection.withTenantTransaction(CONTEXT, async () => 'tenant');
    await connection.withOrganizationSetupTransaction('FAKE_ORG_A', async () => 'setup');

    expect(fake.state.pools).toHaveLength(poolsBefore + 1);
    expect(latestPool().config).toMatchObject({ user: APP_DB_USER, password: APP_DB_PASSWORD });
  });

  it('rejects every invalid organization id before creating a pool or acquiring a client', async () => {
    const poolsBefore = fake.state.pools.length;
    const invalidIds: unknown[] = ['', ' FAKE_ORG_A', 'FAKE_ORG_A ', 'O'.repeat(51), 'FAKE\u0000ORG', 42, undefined, null];

    for (const organizationId of invalidIds) {
      await expect(
        connection.withOrganizationSetupTransaction(organizationId as string, async () => 'unreachable'),
      ).rejects.toBeInstanceOf(connection.TenantContextError);
    }

    expect(fake.state.pools).toHaveLength(poolsBefore);
  });

  it('a callback error is rethrown after ROLLBACK and nothing is committed', async () => {
    const failure = new Error('fake setup failure');

    await expect(
      connection.withOrganizationSetupTransaction('FAKE_ORG_A', async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_ORGANIZATION_SETUP_CONTEXT_SQL, 'ROLLBACK']);
    expect(sentSql(client)).not.toContain('COMMIT');
  });
});

// ---------------------------------------------------------------------------
// G5: terminal pool lifecycle (OPEN -> CLOSING -> CLOSED)
// ---------------------------------------------------------------------------

describe('G5: pool lifecycle', () => {
  it('OPEN: creates the application pool lazily, once, and reuses it', async () => {
    expect(poolsCreatedByImport).toBe(0);
    const poolsBefore = fake.state.pools.length;

    await connection.withTenantTransaction(CONTEXT, async () => 'one');
    await connection.withTenantTransaction(CONTEXT, async () => 'two');

    expect(fake.state.pools).toHaveLength(poolsBefore + 1);
    expect(latestPool().connect).toHaveBeenCalledTimes(2);
    expect(onlyClient().release.mock.calls).toEqual([[false], [false]]);
  });

  it('closing before any pool exists creates none, and every later database call is refused', async () => {
    const poolsBefore = fake.state.pools.length;
    const work = vi.fn(async () => 'unreachable');

    await connection.closeDatabasePools();

    await expect(connection.withTenantTransaction(CONTEXT, work)).rejects.toMatchObject(UNAVAILABLE);
    await expect(connection.queryLoginAccountRows(EMAIL, null)).rejects.toMatchObject(UNAVAILABLE);
    expect(work).not.toHaveBeenCalled();
    expect(fake.state.pools).toHaveLength(poolsBefore);
    await expect(connection.closeDatabasePools()).resolves.toBeUndefined();
  });

  it('every caller of closeDatabasePools gets the same close operation, and the pool ends exactly once', async () => {
    await connection.withTenantTransaction(CONTEXT, async () => 'open');
    const pool = latestPool();

    const first = connection.closeDatabasePools();
    const second = connection.closeDatabasePools();
    expect(second).toBe(first);
    await Promise.all([first, second]);
    const afterClosed = connection.closeDatabasePools();
    expect(afterClosed).toBe(first);
    await afterClosed;

    expect(pool.end).toHaveBeenCalledTimes(1);
    expect(onlyClient().destroyed).toBe(true); // the idle client was closed
  });

  it('CLOSING: a transaction already holding a client finishes; new work is refused and no pool is created', async () => {
    const gate = Promise.withResolvers<void>();
    const callbackStarted = Promise.withResolvers<void>();
    const inFlight = connection.withTenantTransaction(CONTEXT, async (client) => {
      callbackStarted.resolve();
      await gate.promise;
      await client.query('UPDATE fake_items SET name = $1', ['x']);
      return 'finished';
    });
    await callbackStarted.promise;
    const pool = latestPool();
    const poolsBefore = fake.state.pools.length;
    let closed = false;
    const closing = connection.closeDatabasePools().then(() => {
      closed = true;
    });

    const work = vi.fn(async () => 'unreachable');
    await expect(connection.withTenantTransaction(CONTEXT, work)).rejects.toMatchObject(UNAVAILABLE);
    await expect(connection.queryLoginAccountRows(EMAIL, null)).rejects.toMatchObject(UNAVAILABLE);
    expect(work).not.toHaveBeenCalled();
    expect(closed).toBe(false); // still waiting for the transaction in progress

    gate.resolve();
    await expect(inFlight).resolves.toBe('finished');
    await closing;

    expect(closed).toBe(true);
    expect(fake.state.pools).toHaveLength(poolsBefore);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(pool.end).toHaveBeenCalledTimes(1);
    const client = onlyClient();
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'UPDATE fake_items SET name = $1', 'COMMIT']);
    expect(client.release.mock.calls).toEqual([[false]]);
    expect(client.destroyed).toBe(true); // released while the pool was ending: closed, not kept
  });

  it('a transaction that requested its client just before closing began still completes', async () => {
    const transaction = connection.withTenantTransaction(CONTEXT, async (client) => {
      await client.query('SELECT 1 AS before_close');
      return 'completed';
    });
    // The client was requested synchronously above; closing starts while it is being acquired.
    const closing = connection.closeDatabasePools();

    await expect(transaction).resolves.toBe('completed');
    await closing;

    expect(latestPool().end).toHaveBeenCalledTimes(1);
    expect(sentSql(onlyClient())).toEqual(['BEGIN', SET_CONTEXT_SQL, 'SELECT 1 AS before_close', 'COMMIT']);
    expect(onlyClient().destroyed).toBe(true);
  });

  it('CLOSED: pools are never recreated, database access keeps failing, and closing again is safe', async () => {
    await connection.withTenantTransaction(CONTEXT, async () => 'open');
    await connection.closeDatabasePools();
    const pool = latestPool();
    const poolsBefore = fake.state.pools.length;

    for (const attempt of [1, 2, 3]) {
      await expect(connection.withTenantTransaction(CONTEXT, async () => attempt)).rejects.toMatchObject(UNAVAILABLE);
      await expect(connection.queryLoginAccountRows(EMAIL, null)).rejects.toMatchObject(UNAVAILABLE);
      await expect(connection.closeDatabasePools()).resolves.toBeUndefined();
    }

    expect(fake.state.pools).toHaveLength(poolsBefore);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it('a pool that cannot be closed makes the close operation reject, logs only the error type, and the database stays closed', async () => {
    await connection.withTenantTransaction(CONTEXT, async () => 'open');
    fake.state.failEnd = true;

    const first = connection.closeDatabasePools();
    const error = await caught(first);

    expect(error.name).toBe('DatabasePoolCloseError');
    expect(error.message).toBe('One or more database pools could not be closed.');
    expect(connection.closeDatabasePools()).toBe(first);
    await expect(connection.withTenantTransaction(CONTEXT, async () => 'x')).rejects.toMatchObject(UNAVAILABLE);
    expect(errorLogs()).toEqual([[{ pool: 'app', error: { type: 'Error' } }, POOL_CLOSE_FAILED_LOG]]);
    expectOnlySafeLogging();
  });
});

// ---------------------------------------------------------------------------
// G3: login identity check on every new physical connection
// ---------------------------------------------------------------------------

const LOOKUP_SQL =
  'SELECT user_id, organization_id, organization_status, role_code, user_status, password_hash ' +
  'FROM public.auth_find_login_accounts($1, $2)';

describe('G3: login identity check on every new connection', () => {
  it('checks each new physical connection once, with the fixed statement and a bounded timeout, before any caller gets it', async () => {
    const identity = await import('../../src/database/login-identity.js');

    await connection.withTenantTransaction(CONTEXT, async () => 'one');
    await connection.withTenantTransaction(CONTEXT, async () => 'two');

    const client = onlyClient();
    expect(client.identityChecks).toEqual([
      { text: identity.LOGIN_IDENTITY_SQL, query_timeout: identity.IDENTITY_QUERY_TIMEOUT_MS },
    ]);
    expect(sentSql(client)).toEqual(['BEGIN', SET_CONTEXT_SQL, 'COMMIT', 'BEGIN', SET_CONTEXT_SQL, 'COMMIT']);
    expect(errorLogs()).toEqual([]);
  });

  it('a failed check keeps the connection away from transaction code, and the pool stays disabled until restart', async () => {
    fake.state.identity = () => identityResult({ ...GOOD_APP_IDENTITY, superuser: true });
    const work = vi.fn(async () => 'unreachable');

    const error = await caught(connection.withTenantTransaction(CONTEXT, work));

    expect(error).toBeInstanceOf(connection.DatabaseConfigurationError);
    expect(error.message).toBe('The database login configuration is not allowed.');
    expect(work).not.toHaveBeenCalled();
    const pool = latestPool();
    const rejected = clientAt(pool, 0);
    expect(rejected.sent).toEqual([]); // not even BEGIN
    expect(rejected.destroyed).toBe(true);
    expect(rejected.checkedOut).toBe(false);
    expect(rejected.release).not.toHaveBeenCalled();

    // Even if the role is fixed meanwhile, this process does not retry into the pool.
    fake.state.identity = () => identityResult(GOOD_APP_IDENTITY);
    await expect(connection.withTenantTransaction(CONTEXT, work)).rejects.toBeInstanceOf(connection.DatabaseConfigurationError);
    await expect(connection.queryLoginAccountRows(EMAIL, null)).rejects.toBeInstanceOf(connection.DatabaseConfigurationError);
    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(pool.clients).toHaveLength(1);
    expect(work).not.toHaveBeenCalled();
    expect(errorLogs()).toEqual([[{ pool: 'app', checks: ['superuser'] }, IDENTITY_FAILED_LOG]]);
    expectOnlySafeLogging();
  });

  it('a failed check blocks the pre-login account lookup; the lookup statement is never sent', async () => {
    fake.state.identity = () => identityResult({ ...GOOD_APP_IDENTITY, can_execute_lookup: false });

    const error = await caught(connection.queryLoginAccountRows(EMAIL, null));

    expect(error).toBeInstanceOf(connection.DatabaseConfigurationError);
    const pool = latestPool();
    expect(pool.query).toHaveBeenCalledTimes(1);
    const rejected = clientAt(pool, 0);
    expect(rejected.sent).toEqual([]);
    expect(rejected.destroyed).toBe(true);
    await expect(connection.queryLoginAccountRows(EMAIL, null)).rejects.toBeInstanceOf(connection.DatabaseConfigurationError);
    expect(pool.query).toHaveBeenCalledTimes(1); // refused before reaching the pool
    expect(errorLogs()).toEqual([[{ pool: 'app', checks: ['can_execute_lookup'] }, IDENTITY_FAILED_LOG]]);
  });

  it.each([
    ['a database error', () => Promise.reject(sensitiveError('DatabaseError', '42501')), ['query_failed']],
    ['a query timeout', () => Promise.reject(new Error('Query read timeout')), ['query_timeout']],
    ['a malformed result', () => Promise.resolve({ command: 'SELECT', rows: [], rowCount: 0 }), ['malformed_response']],
  ])('fails closed on %s', async (_label, responder, checks) => {
    fake.state.identity = responder;
    const work = vi.fn(async () => 'unreachable');

    const error = await caught(connection.withTenantTransaction(CONTEXT, work));

    expect(error).toBeInstanceOf(connection.DatabaseConfigurationError);
    expect(work).not.toHaveBeenCalled();
    expect(clientAt(latestPool(), 0).destroyed).toBe(true);
    expect(errorLogs()).toEqual([[{ pool: 'app', checks }, IDENTITY_FAILED_LOG]]);
    expectOnlySafeLogging();
  });

  it('the application pool applies the application expectation: a platform-style login is refused', async () => {
    fake.state.identity = () =>
      identityResult({
        ...GOOD_APP_IDENTITY,
        bypassrls: true,
        inherits_app_group: false,
        member_of_app_group: false,
        inherits_platform_group: true,
        member_of_platform_group: true,
        can_execute_lookup: false,
      });

    await expect(connection.withTenantTransaction(CONTEXT, async () => 'x')).rejects.toBeInstanceOf(
      connection.DatabaseConfigurationError,
    );

    expect(errorLogs()).toEqual([
      [{ pool: 'app', checks: ['bypassrls', 'inherits_app_group', 'member_of_platform_group', 'can_execute_lookup'] }, IDENTITY_FAILED_LOG],
    ]);
  });

  it('logs only the pool and fixed check codes, never the role names the database reported', async () => {
    fake.state.identity = () =>
      identityResult({ ...GOOD_APP_IDENTITY, session_user_name: 'leaked_fake_role_name', bypassrls: true });

    const error = await caught(connection.withTenantTransaction(CONTEXT, async () => 'x'));

    const logged = JSON.stringify(LOG_METHODS.map((method) => vi.mocked(loggerModule.logger[method]).mock.calls));
    expect(logged).not.toContain('leaked_fake_role_name');
    expect(`${error.message} ${String(error)} ${JSON.stringify(error)}`).not.toContain('leaked_fake_role_name');
    expect(errorLogs()).toEqual([[{ pool: 'app', checks: ['session_user_mismatch', 'bypassrls'] }, IDENTITY_FAILED_LOG]]);
    expectOnlySafeLogging();
  });

  it('a connection that replaces a discarded one (G2) is checked again', async () => {
    await caught(
      connection.withTenantTransaction(CONTEXT, async () => {
        onlyClient().failConnection(sensitiveError('Error'));
        return 'discarded';
      }),
    );
    await connection.withTenantTransaction(CONTEXT, async () => 'replacement');

    const pool = latestPool();
    expect(pool.clients).toHaveLength(2);
    expect(clientAt(pool, 0).identityChecks).toHaveLength(1);
    expect(clientAt(pool, 1).identityChecks).toHaveLength(1);
    expect(sentSql(clientAt(pool, 1))).toEqual(['BEGIN', SET_CONTEXT_SQL, 'COMMIT']);
  });

  it('a lookup on a verified connection runs the approved statement only', async () => {
    await expect(connection.queryLoginAccountRows(EMAIL, 'FAKEORG')).resolves.toEqual([]);

    const client = onlyClient();
    expect(client.identityChecks).toHaveLength(1);
    expect(client.sent).toEqual([{ sql: LOOKUP_SQL, params: [EMAIL, 'FAKEORG'] }]);
    expect(client.release.mock.calls).toEqual([[]]); // pg-pool releases a healthy client without an error
  });
});


// ---------------------------------------------------------------------------
// D10: verified platform actor transaction
// ---------------------------------------------------------------------------

describe('D10: withPlatformActorTransaction', () => {
  const PLATFORM_IDENTITY: Readonly<Record<string, unknown>> = {
    ...GOOD_APP_IDENTITY,
    session_user_name: PLATFORM_DB_USER,
    bypassrls: true,
    inherits_app_group: false,
    member_of_app_group: false,
    inherits_platform_group: true,
    member_of_platform_group: true,
    can_execute_lookup: false,
  };
  const CONTEXT_PREFIX = 'SELECT public.app_is_platform_identity()';
  const goodRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    platform_identity: true,
    actor_setting: '42',
    active_super_admins: '1',
    ...over,
  });
  const answerContext = (row: Record<string, unknown>, others?: Responder): void => {
    fake.state.identity = () => identityResult(PLATFORM_IDENTITY);
    respond((client, sql, params) => {
      if (sql.startsWith(CONTEXT_PREFIX)) {
        return Promise.resolve({ command: 'SELECT', rows: [row], rowCount: 1 });
      }
      return others !== undefined ? others(client, sql, params) : fake.defaultResponder(client, sql, params);
    });
  };
  const sentSql = (): string[] => onlyClient().sent.map((s) => s.sql);

  it('runs BEGIN, the verification statement (actor as a bound parameter), the work and COMMIT, then keeps the connection', async () => {
    answerContext(goodRow());
    const actor = connection.platformActorFromVerifiedUserId('42');
    const result = await connection.withPlatformActorTransaction(actor, async (client) => {
      await client.query('SELECT 1 AS work');
      return 'done';
    });
    expect(result).toBe('done');
    const sent = onlyClient().sent;
    expect(sent.map((s) => s.sql)).toEqual(['BEGIN', expect.stringContaining(CONTEXT_PREFIX), 'SELECT 1 AS work', 'COMMIT']);
    expect(sent[1]?.params).toEqual(['42']);
    expect(sent[1]?.sql).toContain("set_config('app.current_user_id', $1::text, true)");
    expect(onlyClient().release).toHaveBeenCalledWith(false);
    expect(onlyClient().destroyed).toBe(false);
  });

  it('rejects a connection that the database does not call the platform identity: no work runs and the connection is discarded', async () => {
    answerContext(goodRow({ platform_identity: false }));
    const work = vi.fn(async () => 'never');
    await expect(connection.withPlatformActorTransaction(connection.platformActorFromVerifiedUserId('42'), work)).rejects.toBeInstanceOf(
      connection.PlatformIdentityRejectedError,
    );
    expect(work).not.toHaveBeenCalled();
    expect(sentSql()).not.toContain('COMMIT');
    expect(onlyClient().release).toHaveBeenCalledWith(true);
    expect(onlyClient().destroyed).toBe(true);
  });

  it('treats an actor setting that did not take as an untrustworthy connection', async () => {
    answerContext(goodRow({ actor_setting: '7' }));
    await expect(
      connection.withPlatformActorTransaction(connection.platformActorFromVerifiedUserId('42'), async () => 'never'),
    ).rejects.toBeInstanceOf(connection.PlatformIdentityRejectedError);
    expect(onlyClient().destroyed).toBe(true);
  });

  it('rejects an actor that is no longer an active Super Admin: rolls back, keeps the (healthy) connection', async () => {
    answerContext(goodRow({ active_super_admins: '0' }));
    const work = vi.fn(async () => 'never');
    await expect(connection.withPlatformActorTransaction(connection.platformActorFromVerifiedUserId('42'), work)).rejects.toBeInstanceOf(
      connection.PlatformActorRejectedError,
    );
    expect(work).not.toHaveBeenCalled();
    expect(sentSql()).toContain('ROLLBACK');
    expect(sentSql()).not.toContain('COMMIT');
    expect(onlyClient().release).toHaveBeenCalledWith(false);
  });

  it('rolls the business write back when the audit write fails (same transaction, never committed)', async () => {
    answerContext(goodRow(), (client, sql, params) => {
      if (sql.startsWith('INSERT INTO public.audit_logs')) {
        return Promise.reject(new Error('fabricated audit failure'));
      }
      return fake.defaultResponder(client, sql, params);
    });
    await expect(
      connection.withPlatformActorTransaction(connection.platformActorFromVerifiedUserId('42'), async (client) => {
        await client.query('UPDATE public.organizations SET status = $1 WHERE organization_id = $2', ['suspended', 'org1']);
        await client.query('INSERT INTO public.audit_logs (action) VALUES ($1)', ['platform.organization.status_changed']);
      }),
    ).rejects.toThrow('fabricated audit failure');
    const sql = sentSql();
    expect(sql).toContain('ROLLBACK');
    expect(sql).not.toContain('COMMIT');
    expect(sql.filter((s) => s.startsWith('UPDATE public.organizations'))).toHaveLength(1);
  });

  it('a login that is not the platform login cannot use the platform pool (identity check at connect)', async () => {
    fake.state.identity = () => identityResult(GOOD_APP_IDENTITY); // a tenant-style login configured as the platform login
    await expect(
      connection.withPlatformActorTransaction(connection.platformActorFromVerifiedUserId('42'), async () => 'never'),
    ).rejects.toBeInstanceOf(connection.DatabaseConfigurationError);
  });

  it('brands only plain positive BIGINT strings as an actor id', () => {
    for (const bad of ['', '0', '01', ' 1', '1 ', '1;DROP TABLE users', '-5', '1.5', 'abc', '12345678901234567890', '１２']) {
      expect(() => connection.platformActorFromVerifiedUserId(bad)).toThrow(connection.PlatformActorRejectedError);
    }
    expect(connection.platformActorFromVerifiedUserId('1')).toBe('1');
    expect(connection.platformActorFromVerifiedUserId('123456789012345678')).toBe('123456789012345678');
  });
});
