/**
 * Unit tests for the pre-login account lookup service.
 *
 * Only the smallest database boundary is mocked: the `pg` Pool class. The real
 * queryLoginAccountRows (src/database/connection.ts) and the real service validation and
 * result handling run. No database, network or .env access: fabricated environment values
 * are set with vi.stubEnv before the modules are loaded. All identities, hashes and
 * credentials below are fabricated.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// pg mock (hoisted so it is in place before connection.ts imports pg)
// ---------------------------------------------------------------------------

const pg = vi.hoisted(() => {
  const query = vi.fn();
  const connect = vi.fn();
  const configs: Record<string, unknown>[] = [];
  class Pool {
    query = query;
    connect = connect;
    on = vi.fn();
    end = vi.fn(async () => undefined);
    constructor(config: Record<string, unknown>) {
      configs.push(config);
    }
  }
  return { query, connect, configs, Pool };
});

vi.mock('pg', () => ({ Pool: pg.Pool, default: { Pool: pg.Pool } }));

// ---------------------------------------------------------------------------
// Fabricated values
// ---------------------------------------------------------------------------

const APP_DB_USER = 'fake_app_user';
const APP_DB_PASSWORD = 'FAKE-db-password-unit-test';
const EMAIL = 'fake.user@example.test';
const EMPLOYEE_CODE = 'FAKE-EMP-0042';
const ORG_CODE = 'FAKEORG';
const HASH_A = '$argon2id$v=19$m=19456,t=2,p=1$RkFLRXNhbHRBQUFBQUFBQQ$RkFLRWhhc2hBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE';
const HASH_B = '$argon2id$v=19$m=19456,t=2,p=1$RkFLRXNhbHRCQkJCQkJCQg$RkFLRWhhc2hCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI';

const EXPECTED_SQL =
  'SELECT user_id, organization_id, organization_status, role_code, user_status, password_hash ' +
  'FROM public.auth_find_login_accounts($1, $2)';

type Service = typeof import('../../src/modules/auth/account-lookup.service.js');
type Connection = typeof import('../../src/database/connection.js');
type LoggerModule = typeof import('../../src/common/logger.js');
let svc: Service;
let connection: Connection;
let loggerModule: LoggerModule;

beforeAll(async () => {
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
    DB_PLATFORM_USER: 'fake_platform_user',
    DB_PLATFORM_PASSWORD: 'FAKE-platform-password',
    REDIS_PASSWORD: '',
  };
  for (const [name, value] of Object.entries(fabricatedEnvironment)) {
    vi.stubEnv(name, value);
  }
  connection = await import('../../src/database/connection.js');
  loggerModule = await import('../../src/common/logger.js');
  svc = await import('../../src/modules/auth/account-lookup.service.js');
});

const LOG_METHODS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

beforeEach(() => {
  pg.query.mockReset();
  pg.connect.mockReset();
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

/** A valid function row; individual columns can be replaced or removed (undefined). */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    user_id: '4242',
    organization_id: 'TEST_ORG_FAKE_01',
    organization_status: 'active',
    role_code: 'EMPLOYEE',
    user_status: 'active',
    password_hash: HASH_A,
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete base[name];
    } else {
      base[name] = value;
    }
  }
  return base;
}

const returnRows = (rows: unknown[]): void => {
  pg.query.mockResolvedValueOnce({ rows, rowCount: rows.length });
};

/** Every SQL text sent through the mocked pool. */
const sentSql = (): string[] => pg.query.mock.calls.map((call) => String(call[0]));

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

function expectNothingLogged(): void {
  for (const method of LOG_METHODS) {
    expect(loggerModule.logger[method]).not.toHaveBeenCalled();
  }
  for (const method of CONSOLE_METHODS) {
    expect(console[method]).not.toHaveBeenCalled();
  }
}

// ---------------------------------------------------------------------------
// 1-4: valid inputs and parameter passing
// ---------------------------------------------------------------------------

describe('valid lookups', () => {
  it('1. looks up an email identifier, passed unchanged', async () => {
    returnRows([row()]);
    const result = await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    expect(result.kind).toBe('single');
    expect(pg.query).toHaveBeenCalledTimes(1);
    expect(pg.query.mock.calls[0]?.[1]).toEqual([EMAIL, null]);
  });

  it('2. looks up an employee-code identifier without trimming or case changes', async () => {
    returnRows([row()]);
    const raw = `  ${EMPLOYEE_CODE.toLowerCase()} `;
    await svc.findLoginAccounts({ loginIdentifier: raw });
    expect(pg.query.mock.calls[0]?.[1]).toEqual([raw, null]);
  });

  it('3. passes a supplied organization code unchanged as the second parameter', async () => {
    returnRows([row()]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL, organizationCode: ` ${ORG_CODE} ` });
    expect(pg.query.mock.calls[0]?.[1]).toEqual([EMAIL, ` ${ORG_CODE} `]);
  });

  it('4. passes an omitted (or null) organization code as null', async () => {
    returnRows([]);
    returnRows([]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    await svc.findLoginAccounts({ loginIdentifier: EMAIL, organizationCode: null });
    expect(pg.query.mock.calls[0]?.[1]).toEqual([EMAIL, null]);
    expect(pg.query.mock.calls[1]?.[1]).toEqual([EMAIL, null]);
  });

  it('accepts inputs exactly at the length limits (counted in characters)', async () => {
    returnRows([]);
    returnRows([]);
    await svc.findLoginAccounts({ loginIdentifier: 'a'.repeat(255), organizationCode: 'O'.repeat(50) });
    await svc.findLoginAccounts({ loginIdentifier: '\u{1F600}'.repeat(255) }); // 255 characters, 510 UTF-16 units
    expect(pg.query).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// 5-8: invalid inputs are rejected before any database access
// ---------------------------------------------------------------------------

describe('input validation', () => {
  const rejects = async (input: unknown, field: string): Promise<void> => {
    const error = await caught(svc.findLoginAccounts(input as never));
    expect(error).toBeInstanceOf(svc.AccountLookupInputError);
    expect((error as InstanceType<Service['AccountLookupInputError']>).field).toBe(field);
    expect(pg.query).not.toHaveBeenCalled();
    expect(pg.connect).not.toHaveBeenCalled();
  };

  it('5. rejects an empty identifier', async () => {
    await rejects({ loginIdentifier: '' }, 'loginIdentifier');
  });

  it('6. rejects whitespace-only identifiers', async () => {
    for (const blank of [' ', '   ', '\t', '\n \r', ' ']) {
      await rejects({ loginIdentifier: blank }, 'loginIdentifier');
    }
  });

  it('7. rejects an identifier longer than 255 characters', async () => {
    await rejects({ loginIdentifier: 'a'.repeat(256) }, 'loginIdentifier');
    await rejects({ loginIdentifier: '\u{1F600}'.repeat(256) }, 'loginIdentifier');
  });

  it('8. rejects invalid organization codes', async () => {
    for (const code of ['', '  ', '\t', 'O'.repeat(51), 42, true, {}, `ORG\u0000`]) {
      await rejects({ loginIdentifier: EMAIL, organizationCode: code }, 'organizationCode');
    }
  });

  it('rejects non-string identifiers and NUL characters', async () => {
    for (const value of [undefined, null, 42, ['x'], {}, `a\u0000b`]) {
      await rejects({ loginIdentifier: value }, 'loginIdentifier');
    }
  });

  it('rejects non-object input and identity claims supplied by the caller', async () => {
    for (const input of [null, undefined, 'x', 42, [EMAIL]]) {
      await rejects(input, 'input');
    }
    for (const extra of ['organizationId', 'userId', 'roleCode', 'role']) {
      await rejects({ loginIdentifier: EMAIL, [extra]: 'x' }, 'input');
    }
  });
});

// ---------------------------------------------------------------------------
// 9-11: the query boundary
// ---------------------------------------------------------------------------

describe('database access', () => {
  it('9. sends fixed, parameterized SQL with the input only in the parameter array', async () => {
    returnRows([]);
    const hostile = "x'); DROP TABLE users; --";
    await svc.findLoginAccounts({ loginIdentifier: hostile, organizationCode: "o' OR '1'='1" });
    const [sql, params] = pg.query.mock.calls[0] ?? [];
    expect(sql).toBe(EXPECTED_SQL);
    expect(String(sql)).not.toContain(hostile);
    expect(String(sql)).not.toContain('DROP');
    expect(params).toEqual([hostile, "o' OR '1'='1"]);
  });

  it('10. calls only the approved function, once, on the application pool', async () => {
    returnRows([row()]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL, organizationCode: ORG_CODE });
    expect(sentSql()).toEqual([EXPECTED_SQL]);
    expect(pg.configs).toHaveLength(1);
    expect(pg.configs[0]).toMatchObject({ user: APP_DB_USER, application_name: 'ai-call-api' });
    expect(pg.configs.some((config) => config['user'] === 'fake_platform_user')).toBe(false);
  });

  it('11. runs no direct table query, no transaction and no tenant context', async () => {
    returnRows([row()]);
    returnRows([]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    await svc.findLoginAccounts({ loginIdentifier: EMPLOYEE_CODE, organizationCode: ORG_CODE });
    expect(pg.connect).not.toHaveBeenCalled(); // no dedicated client, so no BEGIN/COMMIT
    for (const sql of sentSql()) {
      expect(sql).toBe(EXPECTED_SQL);
      expect(sql).not.toMatch(/\b(users|employees|organizations|roles)\b/i);
      expect(sql).not.toMatch(/set_config|BEGIN|COMMIT|SET\s/i);
    }
  });

  it('the connection module exposes no pool and no general query helper', () => {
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
    expect(connection.queryLoginAccountRows.length).toBe(2); // (identifier, organizationCode) only
  });
});

// ---------------------------------------------------------------------------
// 12-15: result handling
// ---------------------------------------------------------------------------

describe('results', () => {
  it('12. returns a no-match result for zero rows', async () => {
    returnRows([]);
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).resolves.toEqual({ kind: 'none' });
  });

  it('13. returns the typed account for exactly one row', async () => {
    returnRows([row()]);
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).resolves.toEqual({
      kind: 'single',
      account: {
        userId: '4242',
        organizationId: 'TEST_ORG_FAKE_01',
        organizationStatus: 'active',
        roleCode: 'EMPLOYEE',
        userStatus: 'active',
        passwordHash: HASH_A,
      },
    });
  });

  it('preserves inactive and suspended statuses for the login layer to decide', async () => {
    returnRows([row({ user_status: 'suspended', organization_status: 'inactive' })]);
    const result = await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    expect(result).toMatchObject({ kind: 'single', account: { userStatus: 'suspended', organizationStatus: 'inactive' } });
  });

  it('14. never selects an account when several match, and returns no account data', async () => {
    returnRows([row(), row({ user_id: '4243', organization_id: 'TEST_ORG_FAKE_02', password_hash: HASH_B })]);
    const result = await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    expect(result).toEqual({ kind: 'ambiguous', matchCount: 2 });
    const serialized = JSON.stringify(result);
    for (const leaked of [HASH_A, HASH_B, '4242', '4243', 'TEST_ORG_FAKE_01', 'TEST_ORG_FAKE_02']) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it('reports up to the function limit of 5 matches as ambiguous', async () => {
    returnRows([1, 2, 3, 4, 5].map((n) => row({ user_id: String(n) })));
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).resolves.toEqual({ kind: 'ambiguous', matchCount: 5 });
  });

  it('15. preserves SUPER_ADMIN exactly (no organization) for the login layer to reject', async () => {
    returnRows([row({ role_code: 'SUPER_ADMIN', organization_id: null, organization_status: null })]);
    const result = await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    expect(result).toEqual({
      kind: 'single',
      account: {
        userId: '4242',
        organizationId: null,
        organizationStatus: null,
        roleCode: 'SUPER_ADMIN',
        userStatus: 'active',
        passwordHash: HASH_A,
      },
    });
    // It is not converted into a tenant account: no organization is invented.
    if (result.kind === 'single') {
      expect(result.account.organizationId).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// Malformed rows: a safe data-integrity error, never skipped or selected around
// ---------------------------------------------------------------------------

describe('malformed rows', () => {
  const malformed: [string, unknown][] = [
    ['user_id as a number', row({ user_id: 4242 })],
    ['user_id zero', row({ user_id: '0' })],
    ['user_id above BIGINT', row({ user_id: '9223372036854775808' })],
    ['missing column', row({ password_hash: undefined })],
    ['extra column', row({ email: EMAIL })],
    ['empty password hash', row({ password_hash: '' })],
    ['null password hash', row({ password_hash: null })],
    ['over-long password hash', row({ password_hash: 'x'.repeat(256) })],
    ['blank role code', row({ role_code: '  ' })],
    ['unknown user status', row({ user_status: 'deleted' })],
    ['unknown organization status', row({ organization_status: 'ACTIVE' })],
    ['organization id without status', row({ organization_status: null })],
    ['organization status without id', row({ organization_id: null })],
    ['over-long organization id', row({ organization_id: 'O'.repeat(51) })],
    // G7: organization ids follow the shared tenant identifier rules.
    ['organization id with a leading space', row({ organization_id: ' TEST_ORG_FAKE_01' })],
    ['organization id with a trailing TAB', row({ organization_id: 'TEST_ORG_FAKE_01\t' })],
    ['organization id with NUL', row({ organization_id: 'TEST\u0000ORG' })],
    ['organization id with LF inside', row({ organization_id: 'TEST\nORG' })],
    ['organization id with DEL', row({ organization_id: 'TEST\u007FORG' })],
    ['organization id with NEL', row({ organization_id: 'TEST\u0085ORG' })],
    ['organization id with an unpaired surrogate', row({ organization_id: 'TEST\uD800ORG' })],
    ['organization id over 50 UTF-16 code units', row({ organization_id: '\u{1F600}'.repeat(26) })],
    ['null row', null],
    ['array row', ['4242']],
  ];

  for (const [label, badRow] of malformed) {
    it(`fails with AccountLookupDataError for ${label}`, async () => {
      returnRows([badRow]);
      const error = await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL }));
      expect(error).toBeInstanceOf(svc.AccountLookupDataError);
      expect(error.message).toBe('The account lookup returned unexpected data.');
    });
  }

  it('G7: accepts organization ids with non-ASCII letters', async () => {
    returnRows([row({ organization_id: 'ÖRG_東京' })]);
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).resolves.toMatchObject({
      kind: 'single',
      account: { organizationId: 'ÖRG_東京' },
    });
  });

  it('G7: login identifiers and organization codes keep their own, unchanged input rules', async () => {
    // Only blank values and NUL are refused there. Other control characters are passed through
    // unchanged, and the SQL function decides.
    returnRows([]);
    const identifier = 'fake\tuser\n@example.test';
    const code = 'ORG\u007F\u0085';
    await svc.findLoginAccounts({ loginIdentifier: identifier, organizationCode: code });
    expect(pg.query.mock.calls[0]?.[1]).toEqual([identifier, code]);
  });

  it('fails (does not skip) when one of several rows is malformed', async () => {
    returnRows([row(), row({ user_id: '4243', user_status: 'unknown' })]);
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).rejects.toBeInstanceOf(svc.AccountLookupDataError);
    returnRows([row({ user_id: 'bad' }), row({ user_id: '4243' })]);
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).rejects.toBeInstanceOf(svc.AccountLookupDataError);
  });

  it('fails for duplicate user ids, more rows than the function limit, or a non-array result', async () => {
    returnRows([row(), row()]);
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).rejects.toBeInstanceOf(svc.AccountLookupDataError);
    returnRows([1, 2, 3, 4, 5, 6].map((n) => row({ user_id: String(n) })));
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).rejects.toBeInstanceOf(svc.AccountLookupDataError);
    pg.query.mockResolvedValueOnce({ rows: undefined });
    await expect(svc.findLoginAccounts({ loginIdentifier: EMAIL })).rejects.toBeInstanceOf(svc.AccountLookupDataError);
  });

  it('includes no row content in the data error', async () => {
    returnRows([row({ user_status: 'weird' })]);
    const error = await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL }));
    const text = `${error.message} ${String(error)} ${JSON.stringify(error)} ${String(error.stack)}`;
    for (const leaked of [HASH_A, '4242', 'TEST_ORG_FAKE_01', EMAIL, 'weird']) {
      expect(text).not.toContain(leaked);
    }
  });
});

// ---------------------------------------------------------------------------
// 16-18: errors and logging
// ---------------------------------------------------------------------------

/** A fabricated pg-style error carrying sensitive-looking details. */
function databaseError(code: string | undefined): Error {
  const error = new Error(
    `failed: ${EXPECTED_SQL} with ${EMAIL} ${HASH_A} password=${APP_DB_PASSWORD} postgres://${APP_DB_USER}:${APP_DB_PASSWORD}@db/fake`,
  ) as Error & Record<string, unknown>;
  if (code !== undefined) {
    error['code'] = code;
  }
  error['detail'] = `Key (email)=(${EMAIL})`;
  error['where'] = EXPECTED_SQL;
  return error;
}

describe('database failures', () => {
  const cases: [string | undefined, string, string | null][] = [
    ['ECONNREFUSED', 'connection', 'ECONNREFUSED'],
    ['ETIMEDOUT', 'connection', 'ETIMEDOUT'],
    ['08006', 'connection', '08006'],
    ['57P01', 'connection', '57P01'],
    ['53300', 'connection', '53300'],
    ['28P01', 'configuration', '28P01'],
    ['42501', 'configuration', '42501'],
    ['42883', 'configuration', '42883'],
    ['3D000', 'configuration', '3D000'],
    ['57014', 'query', '57014'],
    ['XX000', 'query', 'XX000'],
    [undefined, 'unknown', null],
    ['not a code; DROP', 'unknown', null],
  ];

  for (const [code, category, databaseCode] of cases) {
    it(`16. categorizes ${String(code)} as ${category} and never as "no match"`, async () => {
      pg.query.mockRejectedValueOnce(databaseError(code));
      const error = await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL }));
      expect(error).toBeInstanceOf(svc.AccountLookupUnavailableError);
      const unavailable = error as InstanceType<Service['AccountLookupUnavailableError']>;
      expect(unavailable.category).toBe(category);
      expect(unavailable.databaseCode).toBe(databaseCode);
    });
  }

  it('16. categorizes a non-Error rejection as unknown', async () => {
    pg.query.mockRejectedValueOnce('raw string with ' + EMAIL);
    const error = await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL }));
    expect(error).toMatchObject({ name: 'AccountLookupUnavailableError', category: 'unknown', databaseCode: null });
  });

  it('17. errors leak no SQL, identifiers, hashes, credentials or the original error', async () => {
    pg.query.mockRejectedValueOnce(databaseError('08006'));
    const error = await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL, organizationCode: ORG_CODE }));
    expect(error.message).toBe('The account lookup is temporarily unavailable.');
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error).sort()).toEqual(['category', 'databaseCode', 'name']);
    const text = `${error.message} ${String(error)} ${JSON.stringify(error)} ${String(error.stack)}`;
    for (const leaked of [EMAIL, ORG_CODE, HASH_A, APP_DB_PASSWORD, APP_DB_USER, 'auth_find_login_accounts', 'SELECT', 'postgres://']) {
      expect(text).not.toContain(leaked);
    }
  });

  it('17. input errors leak no input values', async () => {
    const secretLooking = `${'z'.repeat(250)}-${APP_DB_PASSWORD}`;
    const error = await caught(svc.findLoginAccounts({ loginIdentifier: secretLooking }));
    expect(error.message).toBe('The account lookup input is not valid.');
    const text = `${String(error)} ${JSON.stringify(error)} ${String(error.stack)}`;
    expect(text).not.toContain(APP_DB_PASSWORD);
  });

  it('18. logs nothing on success, no match, ambiguity, invalid input, bad data or failure', async () => {
    returnRows([row()]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    returnRows([]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    returnRows([row(), row({ user_id: '4243' })]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    await caught(svc.findLoginAccounts({ loginIdentifier: ' ' }));
    returnRows([row({ password_hash: '' })]);
    await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL }));
    pg.query.mockRejectedValueOnce(databaseError('08006'));
    await caught(svc.findLoginAccounts({ loginIdentifier: EMAIL }));
    expectNothingLogged();
  });

  it('18b. emits no sensitive value through the logger, child loggers, console or stdout/stderr', async () => {
    // Pass-through spies (output is NOT suppressed or altered), restored by afterEach. Tests in
    // this file run sequentially, so the spies only observe this test's own work. The logger
    // level is 'silent' under NODE_ENV=test, so pino itself would write nothing: the method and
    // child() spies are what prove the service never CALLS the logger.
    const written: string[] = [];
    const capture = (chunk: unknown): void => {
      written.push(typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
    };
    const realStdoutWrite = process.stdout.write.bind(process.stdout);
    const realStderrWrite = process.stderr.write.bind(process.stderr);
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: never[]) => {
      capture(chunk);
      return realStdoutWrite(chunk as string, ...rest);
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: never[]) => {
      capture(chunk);
      return realStderrWrite(chunk as string, ...rest);
    }) as typeof process.stderr.write);
    const childSpy = vi.spyOn(loggerModule.logger, 'child');

    const sensitiveParams = { loginIdentifier: EMAIL, organizationCode: ORG_CODE };
    returnRows([row()]);
    await svc.findLoginAccounts(sensitiveParams);
    returnRows([row(), row({ user_id: '4243', password_hash: HASH_B })]);
    await svc.findLoginAccounts(sensitiveParams);
    returnRows([row({ role_code: 'SUPER_ADMIN', organization_id: null, organization_status: null })]);
    await svc.findLoginAccounts({ loginIdentifier: EMAIL });
    returnRows([row({ password_hash: `${HASH_A}${'x'.repeat(300)}` })]);
    await caught(svc.findLoginAccounts(sensitiveParams));
    await caught(svc.findLoginAccounts({ loginIdentifier: `${EMAIL}${'y'.repeat(300)}` }));
    for (const code of ['08006', '28P01', 'XX000', undefined]) {
      pg.query.mockRejectedValueOnce(databaseError(code)); // message carries SQL, params, hash, connection string
      await caught(svc.findLoginAccounts(sensitiveParams));
    }

    expectNothingLogged();
    expect(childSpy).not.toHaveBeenCalled();
    const output = written.join('\n');
    for (const leaked of [EMAIL, ORG_CODE, HASH_A, HASH_B, APP_DB_PASSWORD, APP_DB_USER, 'postgres://', 'auth_find_login_accounts', 'Key (email)']) {
      expect(output).not.toContain(leaked);
    }
  });
});

// ---------------------------------------------------------------------------
// DatabaseConfigurationError -> 'configuration' (fresh, isolated module graph)
// ---------------------------------------------------------------------------

describe('database configuration error', () => {
  const ENVIRONMENT_MODULE = '../../src/config/environment.js';
  const FORGED_SUPERUSER_PASSWORD = 'FAKE-superuser-password-must-never-leak';

  afterEach(() => {
    vi.doUnmock(ENVIRONMENT_MODULE);
    vi.resetModules();
  });

  it('maps a forbidden pool login to category "configuration" without creating a pool or leaking details', async () => {
    // environment.ts already rejects DB_APP_USER=postgres, so this path cannot be reached with
    // environment variables alone. To exercise the defence-in-depth check in getAppPool(),
    // a FRESH module graph is loaded in which getEnvironment() returns the validated, fabricated
    // configuration with only the application login replaced by the forbidden superuser name.
    vi.resetModules();
    vi.doMock(ENVIRONMENT_MODULE, async (importOriginal) => {
      const actual = await importOriginal<typeof import('../../src/config/environment.js')>();
      const validated = actual.getEnvironment();
      const forged = {
        ...validated,
        database: { ...validated.database, app: { user: ' Postgres ', password: FORGED_SUPERUSER_PASSWORD } },
      };
      return { ...actual, getEnvironment: () => forged };
    });
    const freshConnection = await import('../../src/database/connection.js');
    const freshSvc = await import('../../src/modules/auth/account-lookup.service.js');
    const poolsBefore = pg.configs.length;

    // The low-level operation itself refuses (real getAppPool check, not a mock).
    await expect(freshConnection.queryLoginAccountRows(EMAIL, null)).rejects.toBeInstanceOf(
      freshConnection.DatabaseConfigurationError,
    );

    const error = await caught(freshSvc.findLoginAccounts({ loginIdentifier: EMAIL, organizationCode: ORG_CODE }));
    expect(error).toBeInstanceOf(freshSvc.AccountLookupUnavailableError);
    expect(error).toMatchObject({ name: 'AccountLookupUnavailableError', category: 'configuration', databaseCode: null });
    expect(error.message).toBe('The account lookup is temporarily unavailable.');
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error).sort()).toEqual(['category', 'databaseCode', 'name']);

    // Refused before any pool or connection exists: nothing reached pg.
    expect(pg.configs.length).toBe(poolsBefore);
    expect(pg.query).not.toHaveBeenCalled();
    expect(pg.connect).not.toHaveBeenCalled();

    const text = `${error.message} ${String(error)} ${JSON.stringify(error)} ${String(error.stack)}`;
    for (const leaked of [EMAIL, ORG_CODE, HASH_A, FORGED_SUPERUSER_PASSWORD, APP_DB_PASSWORD, 'Postgres', 'postgres://', 'fake_db_name']) {
      expect(text).not.toContain(leaked);
    }
    for (const method of CONSOLE_METHODS) {
      expect(console[method]).not.toHaveBeenCalled();
    }
  });
});
