/**
 * Unit tests for the C4 first COMPANY_ADMIN provisioning core
 * (src/modules/provisioning/company-admin.provisioning.ts).
 *
 * No database, terminal, network or .env access: the prompter, the hashing and the setup
 * transaction are fakes. The fake transaction commits when the work succeeds and rolls back when
 * it throws, like withOrganizationSetupTransaction. Every name, email, password and hash below is
 * fabricated for this test.
 */
import { describe, expect, it, vi } from 'vitest';
import { PromptCancelledError } from '../../src/common/terminal-prompt.js';
import type { TransactionQueryClient } from '../../src/database/connection.js';
import {
  EXISTING_ADMINS_SQL,
  IDENTIFIER_TAKEN_SQL,
  INSERT_USER_SQL,
  LOCK_SQL,
  MIN_PASSWORD_CHARACTERS,
  ORGANIZATION_SQL,
  ROLE_SQL,
  checkPassword,
  describeOutcome,
  exitCodeOf,
  normalizeEmail,
  normalizeFullName,
  parseProvisioningArguments,
  provisionFirstCompanyAdmin,
  type ProvisioningDependencies,
  type ProvisioningOutcome,
} from '../../src/modules/provisioning/company-admin.provisioning.js';

const GOOD_ARGS = ['--organization-id=h2h001', '--confirm-database=ai_call_m1_scratch'];
const PASSWORD = 'FAKE-test-only-password-0001';
const FAKE_HASH = '$argon2id$v=19$m=19456,t=2,p=1$RkFLRUZBS0VGQUtF$RkFLRS1IQVNILUZBS0UtSEFTSC1GQUtFLUhBU0g';
const RAW_NAME = '  Fake Admin Person  ';
const RAW_EMAIL = '  Fake.Admin@Example.TEST ';
const EMAIL = 'fake.admin@example.test';

type Answer = string | Error;
type Key = 'lock' | 'organization' | 'role' | 'admins' | 'taken' | 'insert';

const SQL_KEYS: ReadonlyMap<string, Key> = new Map<string, Key>([
  [LOCK_SQL, 'lock'],
  [ORGANIZATION_SQL, 'organization'],
  [ROLE_SQL, 'role'],
  [EXISTING_ADMINS_SQL, 'admins'],
  [IDENTIFIER_TAKEN_SQL, 'taken'],
  [INSERT_USER_SQL, 'insert'],
]);

const DEFAULT_ROWS: Readonly<Record<Key, unknown[]>> = {
  lock: [{ pg_advisory_xact_lock: '' }],
  organization: [{ status: 'active' }],
  role: [{ role_id: '2' }],
  admins: [{ admins: 0 }],
  taken: [{ taken: false }],
  insert: [{ user_id: '101' }],
};

interface HarnessOptions {
  readonly argv?: readonly string[];
  readonly answers?: readonly Answer[];
  readonly rows?: Partial<Record<Key, unknown[]>>;
  readonly failOn?: { readonly key: Key; readonly error: unknown };
  readonly interactive?: boolean;
  readonly environment?: { readonly databaseName: string; readonly isProduction: boolean };
  readonly hashFails?: boolean;
}

function harness(options: HarnessOptions = {}) {
  const sent: { key: Key | 'unknown'; sql: string; params: readonly unknown[] | undefined }[] = [];
  const questions: { text: string; hidden: boolean }[] = [];
  const answers = [...(options.answers ?? [RAW_NAME, RAW_EMAIL, PASSWORD, PASSWORD])];
  const outcomeOfTransaction = { committed: false, rolledBack: false };

  const nextAnswer = async (text: string, hidden: boolean): Promise<string> => {
    questions.push({ text, hidden });
    const answer = answers.shift();
    if (answer === undefined) {
      throw new Error('the test supplied too few answers');
    }
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  };

  const client: TransactionQueryClient = {
    query: vi.fn(async (sql: string, params?: readonly unknown[]) => {
      const key = SQL_KEYS.get(sql) ?? 'unknown';
      sent.push({ key, sql, params });
      if (key === 'unknown') {
        throw new Error('unexpected SQL in test');
      }
      if (options.failOn?.key === key) {
        throw options.failOn.error;
      }
      const rows = options.rows?.[key] ?? DEFAULT_ROWS[key];
      return { command: 'SELECT', rowCount: rows.length, rows, oid: 0, fields: [] };
    }) as unknown as TransactionQueryClient['query'],
  };

  const runSetupTransaction = vi.fn(
    async <T>(_organizationId: string, work: (transactionClient: TransactionQueryClient) => Promise<T>): Promise<T> => {
      try {
        const result = await work(client);
        outcomeOfTransaction.committed = true;
        return result;
      } catch (error: unknown) {
        outcomeOfTransaction.rolledBack = true;
        throw error;
      }
    },
  );

  const hashPassword = vi.fn(async (password: string): Promise<string> => {
    if (options.hashFails === true) {
      throw new Error('fake hashing failure');
    }
    expect(password).toBe(PASSWORD);
    return FAKE_HASH;
  });

  const dependencies: ProvisioningDependencies = {
    environment: options.environment ?? { databaseName: 'ai_call_m1_scratch', isProduction: false },
    interactiveTerminal: options.interactive ?? true,
    prompter: {
      askVisible: vi.fn((text: string) => nextAnswer(text, false)),
      askHidden: vi.fn((text: string) => nextAnswer(text, true)),
    },
    hashPassword,
    runSetupTransaction,
  };

  const run = (): Promise<ProvisioningOutcome> => provisionFirstCompanyAdmin(options.argv ?? GOOD_ARGS, dependencies);
  return { run, sent, questions, hashPassword, runSetupTransaction, outcomeOfTransaction };
}

// ---------------------------------------------------------------------------
// Arguments and guards: stopped before any prompt or database access
// ---------------------------------------------------------------------------

describe('arguments', () => {
  it('accepts exactly --organization-id and --confirm-database, in either order', () => {
    expect(parseProvisioningArguments(GOOD_ARGS)).toEqual({
      organizationId: 'h2h001',
      confirmDatabase: 'ai_call_m1_scratch',
    });
    expect(parseProvisioningArguments([...GOOD_ARGS].reverse())).toEqual({
      organizationId: 'h2h001',
      confirmDatabase: 'ai_call_m1_scratch',
    });
  });

  it.each([
    ['no arguments', []],
    ['only one argument', ['--organization-id=h2h001']],
    ['an extra password argument', [...GOOD_ARGS, '--password=FAKE-should-never-be-accepted']],
    ['a password argument instead', ['--organization-id=h2h001', '--password=FAKE-should-never-be-accepted']],
    ['a repeated argument', ['--organization-id=h2h001', '--organization-id=h2h002']],
    ['an empty organization id', ['--organization-id=', '--confirm-database=ai_call_m1_scratch']],
    ['an organization id with spaces around it', ['--organization-id= h2h001', '--confirm-database=ai_call_m1_scratch']],
    ['an organization id that is too long', [`--organization-id=${'o'.repeat(51)}`, '--confirm-database=ai_call_m1_scratch']],
    ['an empty database confirmation', ['--organization-id=h2h001', '--confirm-database=']],
  ])('refuses %s', (_label, argv) => {
    expect(parseProvisioningArguments(argv)).toBeNull();
  });
});

describe('guards (stopped: no prompt, no hashing, no database access)', () => {
  const cases: [string, HarnessOptions, string][] = [
    ['bad arguments', { argv: ['--password=FAKE-should-never-be-accepted'] }, 'bad_arguments'],
    ['input or output that is not a terminal', { interactive: false }, 'not_interactive'],
    ['production', { environment: { databaseName: 'ai_call_m1_scratch', isProduction: true } }, 'production'],
    ['another configured database', { environment: { databaseName: 'ai_call_intelligence', isProduction: false } }, 'wrong_database'],
    [
      'a confirmation that names another database',
      { argv: ['--organization-id=h2h001', '--confirm-database=ai_call_intelligence'] },
      'wrong_database',
    ],
  ];

  it.each(cases)('stops on %s', async (_label, options, reason) => {
    const test = harness(options);

    const outcome = await test.run();

    expect(outcome).toEqual({ kind: 'stopped', reason });
    expect(exitCodeOf(outcome)).toBe(2);
    expect(test.questions).toEqual([]);
    expect(test.hashPassword).not.toHaveBeenCalled();
    expect(test.runSetupTransaction).not.toHaveBeenCalled();
  });

  it('stops when the person cancels a prompt (Ctrl+C), before hashing or database access', async () => {
    const test = harness({ answers: [RAW_NAME, RAW_EMAIL, new PromptCancelledError()] });

    await expect(test.run()).resolves.toEqual({ kind: 'stopped', reason: 'cancelled' });
    expect(test.hashPassword).not.toHaveBeenCalled();
    expect(test.runSetupTransaction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Prompts and input validation (refused: no hashing, no database access)
// ---------------------------------------------------------------------------

describe('prompts and validation', () => {
  it('asks for the name and email visibly, then the password twice, hidden', async () => {
    const test = harness();

    await test.run();

    expect(test.questions.map((question) => question.hidden)).toEqual([false, false, true, true]);
    expect(test.questions[2]?.text).toContain(String(MIN_PASSWORD_CHARACTERS));
  });

  it('normalizes the full name and the email address', () => {
    expect(normalizeFullName(RAW_NAME)).toBe('Fake Admin Person');
    expect(normalizeEmail(RAW_EMAIL)).toBe(EMAIL);
  });

  it.each([
    ['empty', '   '],
    ['151 characters', 'N'.repeat(151)],
    ['a control character', 'Fake\u0007Name'],
    ['an unpaired surrogate', 'Fake \uD800 Name'],
  ])('refuses a full name that is %s', (_label, name) => {
    expect(normalizeFullName(name)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['without @', 'fake.admin.example.test'],
    ['with two @', 'fake@admin@example.test'],
    ['starting with @', '@example.test'],
    ['ending with @', 'fake.admin@'],
    ['with a space inside', 'fake admin@example.test'],
    ['with non-ASCII letters', 'fäke@example.test'],
    ['longer than 255 characters', `${'a'.repeat(250)}@example.test`],
  ])('refuses an email address that is %s', (_label, email) => {
    expect(normalizeEmail(email)).toBeNull();
  });

  it('checks the password length in characters and bytes, then the confirmation', () => {
    expect(checkPassword('F'.repeat(11), 'F'.repeat(11))).toBe('password_too_short');
    expect(checkPassword('F'.repeat(12), 'F'.repeat(12))).toBeNull();
    // 12 characters outside the Basic Multilingual Plane count as 12 characters, not 24.
    expect(checkPassword('\u{1F511}'.repeat(12), '\u{1F511}'.repeat(12))).toBeNull();
    expect(checkPassword('F'.repeat(1025), 'F'.repeat(1025))).toBe('password_too_long');
    expect(checkPassword('é'.repeat(513), 'é'.repeat(513))).toBe('password_too_long'); // 1026 bytes
    expect(checkPassword(PASSWORD, `${PASSWORD}x`)).toBe('password_mismatch');
  });

  const refusals: [string, Answer[], string][] = [
    ['an invalid name', ['   ', RAW_EMAIL, PASSWORD, PASSWORD], 'invalid_name'],
    ['an invalid email', [RAW_NAME, 'not-an-email', PASSWORD, PASSWORD], 'invalid_email'],
    ['a short password', [RAW_NAME, RAW_EMAIL, 'F'.repeat(11), 'F'.repeat(11)], 'password_too_short'],
    ['a password over 1024 bytes', [RAW_NAME, RAW_EMAIL, 'F'.repeat(1025), 'F'.repeat(1025)], 'password_too_long'],
    ['two different passwords', [RAW_NAME, RAW_EMAIL, PASSWORD, `${PASSWORD}x`], 'password_mismatch'],
  ];

  it.each(refusals)('refuses %s without hashing or database access', async (_label, answers, reason) => {
    const test = harness({ answers });

    const outcome = await test.run();

    expect(outcome).toEqual({ kind: 'refused', reason });
    expect(exitCodeOf(outcome)).toBe(1);
    expect(test.hashPassword).not.toHaveBeenCalled();
    expect(test.runSetupTransaction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The transaction
// ---------------------------------------------------------------------------

describe('the transaction', () => {
  it('creates the account: lock first, then the checks, then one INSERT with the hash and never the password', async () => {
    const test = harness();

    const outcome = await test.run();

    expect(outcome).toEqual({ kind: 'created', organizationId: 'h2h001', userId: '101' });
    expect(exitCodeOf(outcome)).toBe(0);
    expect(test.hashPassword).toHaveBeenCalledTimes(1);
    expect(test.runSetupTransaction).toHaveBeenCalledTimes(1);
    expect(test.runSetupTransaction.mock.calls[0]?.[0]).toBe('h2h001');
    expect(test.sent.map((statement) => statement.key)).toEqual(['lock', 'organization', 'role', 'admins', 'taken', 'insert']);
    expect(test.sent[0]?.params).toEqual(['c4.first_company_admin:h2h001']);
    expect(test.sent[4]?.params).toEqual(['h2h001', EMAIL]);
    expect(test.sent[5]?.params).toEqual(['h2h001', '2', 'Fake Admin Person', EMAIL, FAKE_HASH]);
    expect(JSON.stringify(test.sent)).not.toContain(PASSWORD);
    expect(test.outcomeOfTransaction).toEqual({ committed: true, rolledBack: false });
  });

  it('inserts an active user with fixed columns and no employee record', () => {
    expect(INSERT_USER_SQL).toBe(
      'INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status) ' +
        "VALUES ($1, $2, $3, $4, $5, 'active') RETURNING user_id",
    );
    for (const sql of [LOCK_SQL, ORGANIZATION_SQL, ROLE_SQL, EXISTING_ADMINS_SQL, IDENTIFIER_TAKEN_SQL, INSERT_USER_SQL]) {
      expect(sql).not.toMatch(/employees\s*\(|INSERT INTO public\.employees|UPDATE|DELETE/i);
    }
  });

  const preconditions: [string, HarnessOptions, string][] = [
    ['the organization does not exist', { rows: { organization: [] } }, 'organization_unavailable'],
    ['the organization is not active', { rows: { organization: [{ status: 'suspended' }] } }, 'organization_unavailable'],
    ['the COMPANY_ADMIN role is missing', { rows: { role: [] } }, 'role_missing'],
    ['a COMPANY_ADMIN already exists', { rows: { admins: [{ admins: 1 }] } }, 'already_provisioned'],
    ['the email is already in use (as an email or an employee code)', { rows: { taken: [{ taken: true }] } }, 'already_provisioned'],
  ];

  it.each(preconditions)('refuses when %s, rolls back and never inserts', async (_label, options, reason) => {
    const test = harness(options);

    const outcome = await test.run();

    expect(outcome).toEqual({ kind: 'refused', reason });
    expect(test.sent.map((statement) => statement.key)).not.toContain('insert');
    expect(test.outcomeOfTransaction).toEqual({ committed: false, rolledBack: true });
  });

  it('a duplicate-key error at INSERT (a concurrent run) is refused with the same generic reason', async () => {
    const duplicate = Object.assign(new Error('fake duplicate key'), { code: '23505' });
    const test = harness({ failOn: { key: 'insert', error: duplicate } });

    await expect(test.run()).resolves.toEqual({ kind: 'refused', reason: 'already_provisioned' });
    expect(test.outcomeOfTransaction.rolledBack).toBe(true);
  });

  it('any other database error is a failure, and the transaction is rolled back', async () => {
    const test = harness({ failOn: { key: 'organization', error: new Error('fake connection failure') } });

    const outcome = await test.run();

    expect(outcome).toEqual({ kind: 'failed' });
    expect(exitCodeOf(outcome)).toBe(3);
    expect(test.outcomeOfTransaction).toEqual({ committed: false, rolledBack: true });
  });

  it('a hashing failure is a failure, before any database access', async () => {
    const test = harness({ hashFails: true });

    await expect(test.run()).resolves.toEqual({ kind: 'failed' });
    expect(test.runSetupTransaction).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

describe('output', () => {
  const outcomes: ProvisioningOutcome[] = [
    { kind: 'created', organizationId: 'h2h001', userId: '101' },
    ...(['invalid_name', 'invalid_email', 'password_too_short', 'password_too_long', 'password_mismatch',
      'organization_unavailable', 'role_missing', 'already_provisioned'] as const).map(
      (reason): ProvisioningOutcome => ({ kind: 'refused', reason }),
    ),
    ...(['bad_arguments', 'not_interactive', 'production', 'wrong_database', 'cancelled', 'configuration'] as const).map(
      (reason): ProvisioningOutcome => ({ kind: 'stopped', reason }),
    ),
    { kind: 'failed' },
  ];

  it('prints one fixed RESULT line per outcome, with the right exit code', () => {
    for (const outcome of outcomes) {
      const line = describeOutcome(outcome);
      expect(line).toMatch(/^RESULT: (CREATED|REFUSED|STOPPED|FAILED) - /);
      expect(line).not.toContain('\n');
      expect([0, 1, 2, 3]).toContain(exitCodeOf(outcome));
    }
    expect(describeOutcome(outcomes[0] as ProvisioningOutcome)).toBe(
      'RESULT: CREATED - one COMPANY_ADMIN account for organization h2h001 (user_id 101). ' +
        'The password and its hash were not printed or saved anywhere else.',
    );
  });

  it('never contains the name, email, password or hash, and the core writes nothing to the console', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const outcome = await harness().run();
      const text = outcomes.map(describeOutcome).join('\n') + describeOutcome(outcome);
      for (const secret of [PASSWORD, FAKE_HASH, EMAIL, 'Fake Admin Person', 'argon2']) {
        expect(text).not.toContain(secret);
      }
      for (const spy of consoleSpies) {
        expect(spy).not.toHaveBeenCalled();
      }
      expect(stdoutSpy).not.toHaveBeenCalled();
    } finally {
      for (const spy of consoleSpies) {
        spy.mockRestore();
      }
      stdoutSpy.mockRestore();
    }
  });
});
