/**
 * Unit tests for the tenant login service (Y4 Stage 1).
 *
 * The account lookup, password, token and database modules are replaced by fakes that keep
 * their real error classes, so no test touches PostgreSQL, Argon2 or a signing key.
 * All identities, codes, passwords and hashes are fabricated.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findLoginAccounts: vi.fn(),
  verifyPassword: vi.fn(),
  hashPassword: vi.fn(),
  createTenantAccessToken: vi.fn(),
  withTenantTransaction: vi.fn(),
  query: vi.fn(),
}));

vi.mock('../../src/modules/auth/account-lookup.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/account-lookup.service.js')>()),
  findLoginAccounts: mocks.findLoginAccounts,
}));
vi.mock('../../src/modules/auth/password.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/password.service.js')>()),
  verifyPassword: mocks.verifyPassword,
  hashPassword: mocks.hashPassword,
}));
vi.mock('../../src/modules/auth/token.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/auth/token.service.js')>()),
  createTenantAccessToken: mocks.createTenantAccessToken,
}));
// A complete fake: the real module creates its logger at import time, which needs the
// environment. Only the names used by the login and account-lookup services are provided.
vi.mock('../../src/database/connection.js', () => ({
  withTenantTransaction: mocks.withTenantTransaction,
  queryLoginAccountRows: vi.fn(),
  DatabaseConfigurationError: class DatabaseConfigurationError extends Error {},
}));

import {
  AccountLookupDataError,
  AccountLookupInputError,
  AccountLookupUnavailableError,
} from '../../src/modules/auth/account-lookup.service.js';
import { InvalidPasswordHashError } from '../../src/modules/auth/password.service.js';
import { TokenConfigurationError } from '../../src/modules/auth/token.service.js';
import {
  InvalidCredentialsError,
  LoginInputError,
  LoginUnavailableError,
  TENANT_LOGIN_ROLE_CODES,
  login,
  prepareLoginService,
} from '../../src/modules/auth/login.service.js';

// ---------------------------------------------------------------------------
// Fabricated data
// ---------------------------------------------------------------------------

const ORG_CODE = 'ORG-CODE-TEST';
const IDENTIFIER = 'fabricated.user@example.invalid';
const PASSWORD = 'Fabricated-Password-123!';
const REAL_HASH = '$argon2id$v=19$m=19456,t=2,p=1$ZmFicmljYXRlZHNhbHQ$ZmFicmljYXRlZGhhc2hmYWJyaWNhdGVk';
const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$ZHVtbXlzYWx0ZHVtbXk$ZHVtbXloYXNoZHVtbXloYXNoZHVtbXk';
const TOKEN = 'fabricated.jwt.token';

const ACCOUNT = {
  userId: '4242',
  organizationId: 'org_test_01',
  organizationStatus: 'active',
  roleCode: 'EMPLOYEE',
  userStatus: 'active',
  passwordHash: REAL_HASH,
} as const;

const INPUT = { organizationCode: ORG_CODE, loginIdentifier: IDENTIFIER, password: PASSWORD };
const SENSITIVE = [ORG_CODE, IDENTIFIER, PASSWORD, REAL_HASH, DUMMY_HASH];

const single = (overrides: Record<string, unknown> = {}) => ({ kind: 'single', account: { ...ACCOUNT, ...overrides } });

async function caught(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error: unknown) {
    return error as Error;
  }
  throw new Error('expected the promise to reject');
}

function expectNoSensitiveData(value: unknown): void {
  const text = value instanceof Error ? `${value.name} ${value.message} ${JSON.stringify(value)}` : JSON.stringify(value);
  for (const secret of SENSITIVE) {
    expect(text).not.toContain(secret);
  }
}

beforeEach(() => {
  for (const fn of Object.values(mocks)) {
    fn.mockReset();
  }
  mocks.findLoginAccounts.mockResolvedValue(single());
  mocks.hashPassword.mockResolvedValue(DUMMY_HASH);
  mocks.verifyPassword.mockImplementation(async (password: string, hash: string) => hash === REAL_HASH && password === PASSWORD);
  mocks.createTenantAccessToken.mockResolvedValue({ token: TOKEN, tokenId: 'fabricated-jti', expiresAt: 1_900_000_000 });
  mocks.query.mockResolvedValue({ rows: [{ employment_status: 'active' }] });
  mocks.withTenantTransaction.mockImplementation(async (_context: unknown, work: (client: unknown) => Promise<unknown>) =>
    work({ query: mocks.query }),
  );
});

// ---------------------------------------------------------------------------
// Successful login
// ---------------------------------------------------------------------------

describe('successful login', () => {
  it('issues a tenant token for an active employee with exactly one password verification', async () => {
    const result = await login(INPUT);

    expect(result).toEqual({
      accessToken: TOKEN,
      tokenType: 'Bearer',
      expiresAt: 1_900_000_000,
      user: { userId: '4242', organizationId: 'org_test_01', roleCode: 'EMPLOYEE' },
    });
    expect(mocks.findLoginAccounts).toHaveBeenCalledWith({ loginIdentifier: IDENTIFIER, organizationCode: ORG_CODE });
    expect(mocks.verifyPassword).toHaveBeenCalledTimes(1);
    expect(mocks.verifyPassword).toHaveBeenCalledWith(PASSWORD, REAL_HASH);
    expect(mocks.createTenantAccessToken).toHaveBeenCalledWith({
      userId: '4242',
      organizationId: 'org_test_01',
      roleCode: 'EMPLOYEE',
    });
  });

  it('returns no password hash and exactly the documented fields', async () => {
    const result = await login(INPUT);
    expect(Object.keys(result).sort()).toEqual(['accessToken', 'expiresAt', 'tokenType', 'user']);
    expect(Object.keys(result.user).sort()).toEqual(['organizationId', 'roleCode', 'userId']);
    expect(JSON.stringify(result)).not.toContain(REAL_HASH);
  });

  it('checks the employee status inside the tenant transaction of the verified account', async () => {
    await login(INPUT);
    expect(mocks.withTenantTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.withTenantTransaction.mock.calls[0]?.[0]).toEqual({ organizationId: 'org_test_01', userId: '4242' });
    expect(mocks.query).toHaveBeenCalledWith('SELECT employment_status FROM public.employees WHERE user_id = $1', ['4242']);
  });

  it('creates the token only after the employee check', async () => {
    await login(INPUT);
    const transactionOrder = mocks.withTenantTransaction.mock.invocationCallOrder[0] ?? 0;
    const tokenOrder = mocks.createTenantAccessToken.mock.invocationCallOrder[0] ?? 0;
    expect(tokenOrder).toBeGreaterThan(transactionOrder);
  });

  it('allows a user without an employee record', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    await expect(login(INPUT)).resolves.toMatchObject({ tokenType: 'Bearer' });
  });

  it.each(['COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE'])('allows the tenant role %s', async (roleCode) => {
    mocks.findLoginAccounts.mockResolvedValue(single({ roleCode }));
    await expect(login(INPUT)).resolves.toMatchObject({ user: { roleCode } });
  });

  it('accepts exactly the three tenant roles', () => {
    expect([...TENANT_LOGIN_ROLE_CODES].sort()).toEqual(['COMPANY_ADMIN', 'EMPLOYEE', 'MANAGER']);
  });
});

// ---------------------------------------------------------------------------
// Input validation (before any database access)
// ---------------------------------------------------------------------------

describe('input validation', () => {
  it.each([
    ['no object', null, 'input'],
    ['an array', [], 'input'],
    ['an unexpected field', { ...INPUT, organizationId: 'org_test_01' }, 'input'],
    ['a missing organization code', { loginIdentifier: IDENTIFIER, password: PASSWORD }, 'organizationCode'],
    ['a null organization code', { ...INPUT, organizationCode: null }, 'organizationCode'],
    ['a missing login identifier', { organizationCode: ORG_CODE, password: PASSWORD }, 'loginIdentifier'],
    ['a missing password', { organizationCode: ORG_CODE, loginIdentifier: IDENTIFIER }, 'password'],
    ['an empty password', { ...INPUT, password: '' }, 'password'],
    ['an oversized password', { ...INPUT, password: 'x'.repeat(1025) }, 'password'],
    ['a non-string password', { ...INPUT, password: 12345 }, 'password'],
  ])('rejects %s', async (_label, input, field) => {
    const error = await caught(login(input));
    expect(error).toBeInstanceOf(LoginInputError);
    expect((error as LoginInputError).field).toBe(field);
    expect(mocks.findLoginAccounts).not.toHaveBeenCalled();
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
  });

  it('maps lookup input errors (for example a blank organization code) to LoginInputError', async () => {
    mocks.findLoginAccounts.mockRejectedValue(new AccountLookupInputError('organizationCode'));
    const error = await caught(login({ ...INPUT, organizationCode: '   ' }));
    expect(error).toBeInstanceOf(LoginInputError);
    expect((error as LoginInputError).field).toBe('organizationCode');
  });
});

// ---------------------------------------------------------------------------
// Generic credential failures
// ---------------------------------------------------------------------------

describe('credential failures', () => {
  const cases: Array<[string, () => void, string]> = [
    ['no matching account', () => mocks.findLoginAccounts.mockResolvedValue({ kind: 'none' }), 'no_account'],
    ['several matching accounts', () => mocks.findLoginAccounts.mockResolvedValue({ kind: 'ambiguous', matchCount: 2 }), 'ambiguous_account'],
    ['a wrong password', () => mocks.verifyPassword.mockResolvedValue(false), 'wrong_password'],
    ['a SUPER_ADMIN account', () => mocks.findLoginAccounts.mockResolvedValue(single({ roleCode: 'SUPER_ADMIN', organizationId: null, organizationStatus: null })), 'platform_account'],
    ['an account without an organization', () => mocks.findLoginAccounts.mockResolvedValue(single({ organizationId: null, organizationStatus: null })), 'platform_account'],
    ['an unsupported role', () => mocks.findLoginAccounts.mockResolvedValue(single({ roleCode: 'AUDITOR' })), 'role_not_allowed'],
    ['an inactive user', () => mocks.findLoginAccounts.mockResolvedValue(single({ userStatus: 'inactive' })), 'user_not_active'],
    ['a suspended user', () => mocks.findLoginAccounts.mockResolvedValue(single({ userStatus: 'suspended' })), 'user_not_active'],
    ['an inactive organization', () => mocks.findLoginAccounts.mockResolvedValue(single({ organizationStatus: 'inactive' })), 'organization_not_active'],
    ['a suspended organization', () => mocks.findLoginAccounts.mockResolvedValue(single({ organizationStatus: 'suspended' })), 'organization_not_active'],
    ['an inactive employee', () => mocks.query.mockResolvedValue({ rows: [{ employment_status: 'inactive' }] }), 'employee_not_active'],
  ];

  it.each(cases)('rejects %s with the generic error and issues no token', async (_label, arrange, reason) => {
    arrange();
    const error = await caught(login(INPUT));
    expect(error).toBeInstanceOf(InvalidCredentialsError);
    expect(error.message).toBe('Invalid organization code, login ID or password.');
    expect((error as InvalidCredentialsError).reason).toBe(reason);
    expect(mocks.createTenantAccessToken).not.toHaveBeenCalled();
    expectNoSensitiveData(error);
  });

  it.each(cases)('performs exactly one password verification for %s', async (_label, arrange) => {
    arrange();
    await caught(login(INPUT));
    expect(mocks.verifyPassword).toHaveBeenCalledTimes(1);
  });

  it('uses the dummy hash when no account matched', async () => {
    mocks.findLoginAccounts.mockResolvedValue({ kind: 'none' });
    await caught(login(INPUT));
    expect(mocks.verifyPassword).toHaveBeenCalledWith(PASSWORD, DUMMY_HASH);
  });

  it('never checks statuses or opens a transaction when the password is wrong', async () => {
    mocks.findLoginAccounts.mockResolvedValue(single({ userStatus: 'inactive' }));
    mocks.verifyPassword.mockResolvedValue(false);
    const error = await caught(login(INPUT));
    expect((error as InvalidCredentialsError).reason).toBe('wrong_password');
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
  });

  it('opens no transaction for SUPER_ADMIN, inactive users or inactive organizations', async () => {
    for (const overrides of [
      { roleCode: 'SUPER_ADMIN', organizationId: null, organizationStatus: null },
      { userStatus: 'suspended' },
      { organizationStatus: 'inactive' },
    ]) {
      mocks.findLoginAccounts.mockResolvedValue(single(overrides));
      await caught(login(INPUT));
    }
    expect(mocks.withTenantTransaction).not.toHaveBeenCalled();
  });

  it('treats an unusable stored hash as a generic failure after one dummy verification', async () => {
    mocks.verifyPassword.mockImplementation(async (_password: string, hash: string) => {
      if (hash === REAL_HASH) {
        throw new InvalidPasswordHashError();
      }
      return false;
    });
    const error = await caught(login(INPUT));
    expect(error).toBeInstanceOf(InvalidCredentialsError);
    expect((error as InvalidCredentialsError).reason).toBe('invalid_stored_hash');
    expect(mocks.verifyPassword).toHaveBeenLastCalledWith(PASSWORD, DUMMY_HASH);
    expect(mocks.createTenantAccessToken).not.toHaveBeenCalled();
  });

  it('gives every credential failure the same class and message', async () => {
    const messages = new Set<string>();
    for (const [, arrange] of cases) {
      mocks.findLoginAccounts.mockResolvedValue(single());
      mocks.verifyPassword.mockImplementation(async (password: string, hash: string) => hash === REAL_HASH && password === PASSWORD);
      mocks.query.mockResolvedValue({ rows: [{ employment_status: 'active' }] });
      arrange();
      const error = await caught(login(INPUT));
      expect(error).toBeInstanceOf(InvalidCredentialsError);
      messages.add(error.message);
    }
    expect(messages.size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Infrastructure failures
// ---------------------------------------------------------------------------

describe('infrastructure failures', () => {
  it.each([
    ['the lookup is unavailable', () => mocks.findLoginAccounts.mockRejectedValue(new AccountLookupUnavailableError('connection', 'ECONNREFUSED'))],
    ['the lookup returned malformed data', () => mocks.findLoginAccounts.mockRejectedValue(new AccountLookupDataError())],
    ['the employee transaction fails', () => mocks.withTenantTransaction.mockRejectedValue(new Error('fabricated database failure'))],
    ['the employee status is not an allowed value', () => mocks.query.mockResolvedValue({ rows: [{ employment_status: 'retired' }] })],
    ['several employee rows are returned', () => mocks.query.mockResolvedValue({ rows: [{ employment_status: 'active' }, { employment_status: 'active' }] })],
    ['the token configuration is invalid', () => mocks.createTenantAccessToken.mockRejectedValue(new TokenConfigurationError())],
    ['password verification fails unexpectedly', () => mocks.verifyPassword.mockRejectedValue(new Error('fabricated library failure'))],
  ])('reports LoginUnavailableError when %s', async (_label, arrange) => {
    arrange();
    const error = await caught(login(INPUT));
    expect(error).toBeInstanceOf(LoginUnavailableError);
    expect(error.message).toBe('Login is temporarily unavailable.');
    expectNoSensitiveData(error);
  });

  it('reports LoginUnavailableError when the dummy hash cannot be created', async () => {
    mocks.findLoginAccounts.mockResolvedValue({ kind: 'none' });
    vi.resetModules();
    const fresh = await import('../../src/modules/auth/login.service.js');
    mocks.hashPassword.mockRejectedValue(new Error('fabricated hashing failure'));
    await expect(fresh.login(INPUT)).rejects.toBeInstanceOf(fresh.LoginUnavailableError);
  });
});

// ---------------------------------------------------------------------------
// Dummy hash lifecycle
// ---------------------------------------------------------------------------

describe('dummy hash', () => {
  it('is created once and reused for later failed attempts', async () => {
    vi.resetModules();
    const fresh = await import('../../src/modules/auth/login.service.js');
    mocks.findLoginAccounts.mockResolvedValue({ kind: 'none' });
    await fresh.prepareLoginService();
    await caught(fresh.login(INPUT));
    await caught(fresh.login(INPUT));
    expect(mocks.hashPassword).toHaveBeenCalledTimes(1);
  });

  it('is retried after a failed creation', async () => {
    vi.resetModules();
    const fresh = await import('../../src/modules/auth/login.service.js');
    mocks.hashPassword.mockRejectedValueOnce(new Error('fabricated hashing failure'));
    await expect(fresh.prepareLoginService()).rejects.toBeInstanceOf(fresh.LoginUnavailableError);
    await expect(fresh.prepareLoginService()).resolves.toBeUndefined();
    expect(mocks.hashPassword).toHaveBeenCalledTimes(2);
  });

  it('prepareLoginService can be called safely more than once', async () => {
    await prepareLoginService();
    await prepareLoginService();
    expect(mocks.hashPassword.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
