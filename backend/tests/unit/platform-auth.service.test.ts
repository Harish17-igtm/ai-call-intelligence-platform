import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findLoginAccounts: vi.fn(),
  verifyPlatformPassword: vi.fn(),
  createPlatformAccessToken: vi.fn(),
  checkPlatformFailedIdentifierLimit: vi.fn(),
  recordPlatformFailedLogin: vi.fn(),
}));

vi.mock('../../src/modules/auth/account-lookup.service.js', () => ({
  MAX_LOGIN_IDENTIFIER_LENGTH: 255,
  AccountLookupInputError: class AccountLookupInputError extends Error {},
  findLoginAccounts: mocks.findLoginAccounts,
}));
vi.mock('../../src/modules/platform-auth/platform-password-verification.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/platform-auth/platform-password-verification.js')>()),
  verifyPlatformPassword: mocks.verifyPlatformPassword,
}));
vi.mock('../../src/modules/platform-auth/platform-token.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/modules/platform-auth/platform-token.service.js')>()),
  createPlatformAccessToken: mocks.createPlatformAccessToken,
}));
vi.mock('../../src/modules/platform-auth/platform-rate-limiter.js', () => ({
  PlatformRateLimitUnavailableError: class PlatformRateLimitUnavailableError extends Error {},
  checkPlatformFailedIdentifierLimit: mocks.checkPlatformFailedIdentifierLimit,
  recordPlatformFailedLogin: mocks.recordPlatformFailedLogin,
}));

import {
  authenticatePlatformAccount,
  InvalidPlatformCredentialsError,
  PlatformAuthenticationUnavailableError,
  PlatformRateLimitExceededError,
} from '../../src/modules/platform-auth/platform-auth.service.js';
import { PlatformRateLimitUnavailableError } from '../../src/modules/platform-auth/platform-rate-limiter.js';

const IDENTIFIER = 'platform.user@example.invalid';
const PASSWORD = 'Fabricated-Platform-Password-123!';
const HASH = '$argon2id$FAKE-hash-never-a-real-credential';
const TOKEN = 'fabricated.platform.jwt';
const ACCOUNT = {
  userId: '4242',
  organizationId: null,
  organizationStatus: null,
  roleCode: 'SUPER_ADMIN',
  userStatus: 'active',
  passwordHash: HASH,
} as const;
const single = (overrides: Record<string, unknown> = {}) => ({
  kind: 'single',
  account: { ...ACCOUNT, ...overrides },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findLoginAccounts.mockResolvedValueOnce(single()).mockResolvedValueOnce(single());
  mocks.verifyPlatformPassword.mockResolvedValue('match');
  mocks.createPlatformAccessToken.mockResolvedValue({ token: TOKEN, tokenId: 'fake-id', expiresAt: 1_900_000_000 });
  mocks.checkPlatformFailedIdentifierLimit.mockResolvedValue({ allowed: true });
  mocks.recordPlatformFailedLogin.mockResolvedValue(undefined);
});

async function caught(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected rejection');
}

describe('platform authentication service', () => {
  it('authenticates one active Super Admin with no organization and rechecks state', async () => {
    await expect(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD })).resolves.toEqual({
      accessToken: TOKEN,
      tokenType: 'Bearer',
      expiresAt: 1_900_000_000,
    });
    expect(mocks.findLoginAccounts).toHaveBeenNthCalledWith(1, { loginIdentifier: IDENTIFIER, organizationCode: null });
    expect(mocks.findLoginAccounts).toHaveBeenNthCalledWith(2, { loginIdentifier: IDENTIFIER, organizationCode: null });
    expect(mocks.verifyPlatformPassword).toHaveBeenCalledWith(PASSWORD, HASH);
    expect(mocks.createPlatformAccessToken).toHaveBeenCalledWith(ACCOUNT.userId);
    expect(mocks.recordPlatformFailedLogin).not.toHaveBeenCalled();
  });

  it.each([
    ['tenant account', { roleCode: 'COMPANY_ADMIN', organizationId: 'org-1' }],
    ['non-Super-Admin null-org account', { roleCode: 'EMPLOYEE', organizationId: null }],
    ['Super Admin with an organization', { roleCode: 'SUPER_ADMIN', organizationId: 'org-1' }],
    ['inactive Super Admin', { userStatus: 'inactive' }],
    ['suspended Super Admin', { userStatus: 'suspended' }],
  ])('rejects a %s without verifying its stored hash', async (_label, overrides) => {
    mocks.findLoginAccounts.mockReset();
    mocks.findLoginAccounts.mockResolvedValueOnce(single(overrides));
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(InvalidPlatformCredentialsError);
    expect(mocks.verifyPlatformPassword).toHaveBeenCalledWith(PASSWORD, null);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).toHaveBeenCalledWith(IDENTIFIER);
  });

  it.each([
    ['no account', { kind: 'none' }],
    ['ambiguous accounts', { kind: 'ambiguous', matchCount: 2 }],
  ])('fails closed for %s and performs dummy verification', async (_label, result) => {
    mocks.findLoginAccounts.mockReset();
    mocks.findLoginAccounts.mockResolvedValueOnce(result);
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(InvalidPlatformCredentialsError);
    expect(mocks.verifyPlatformPassword).toHaveBeenCalledWith(PASSWORD, null);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).toHaveBeenCalledWith(IDENTIFIER);
  });

  it('rejects a wrong password generically', async () => {
    mocks.verifyPlatformPassword.mockResolvedValue('mismatch');
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(InvalidPlatformCredentialsError);
    expect(mocks.findLoginAccounts).toHaveBeenCalledTimes(1);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).toHaveBeenCalledWith(IDENTIFIER);
  });

  it('rejects malformed stored hashes after helper dummy work', async () => {
    mocks.verifyPlatformPassword.mockResolvedValue('invalid_hash');
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(InvalidPlatformCredentialsError);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).toHaveBeenCalledWith(IDENTIFIER);
  });

  it.each([
    ['deleted account', { kind: 'none' }],
    ['ambiguous recheck', { kind: 'ambiguous', matchCount: 2 }],
    ['changed ID', single({ userId: '4243' })],
    ['changed role', single({ roleCode: 'EMPLOYEE' })],
    ['changed organization', single({ organizationId: 'org-1', organizationStatus: 'active' })],
    ['changed status', single({ userStatus: 'suspended' })],
    ['changed password hash', single({ passwordHash: '$argon2id$FAKE-new-hash' })],
  ])('does not issue a token after %s during state revalidation', async (_label, recheck) => {
    mocks.findLoginAccounts.mockReset();
    mocks.findLoginAccounts.mockResolvedValueOnce(single()).mockResolvedValueOnce(recheck);
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(InvalidPlatformCredentialsError);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).toHaveBeenCalledWith(IDENTIFIER);
  });

  it('maps lookup failures to a non-sensitive unavailable error', async () => {
    mocks.findLoginAccounts.mockReset();
    mocks.findLoginAccounts.mockRejectedValue(new Error(`contains ${PASSWORD} and ${HASH}`));
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(PlatformAuthenticationUnavailableError);
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain(HASH);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).not.toHaveBeenCalled();
  });

  it('rejects malformed requests before identifier limiting or failed-attempt recording', async () => {
    const error = await caught(authenticatePlatformAccount({
      loginIdentifier: ' ',
      password: PASSWORD,
    }));
    expect(error).toBeInstanceOf(InvalidPlatformCredentialsError);
    expect(mocks.checkPlatformFailedIdentifierLimit).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).not.toHaveBeenCalled();
    expect(mocks.findLoginAccounts).not.toHaveBeenCalled();
  });

  it('returns a platform rate-limit error after five failed attempts', async () => {
    mocks.checkPlatformFailedIdentifierLimit.mockResolvedValue({ allowed: false, resetTime: new Date() });
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(PlatformRateLimitExceededError);
    expect(mocks.findLoginAccounts).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).not.toHaveBeenCalled();
  });

  it('fails closed when identifier Redis limiting is unavailable', async () => {
    mocks.checkPlatformFailedIdentifierLimit.mockRejectedValue(new PlatformRateLimitUnavailableError());
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(PlatformAuthenticationUnavailableError);
    expect(mocks.findLoginAccounts).not.toHaveBeenCalled();
    expect(mocks.recordPlatformFailedLogin).not.toHaveBeenCalled();
  });

  it('does not permit authentication if recording a failed attempt fails', async () => {
    mocks.verifyPlatformPassword.mockResolvedValue('mismatch');
    mocks.recordPlatformFailedLogin.mockRejectedValue(new PlatformRateLimitUnavailableError());
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error).toBeInstanceOf(PlatformAuthenticationUnavailableError);
    expect(mocks.createPlatformAccessToken).not.toHaveBeenCalled();
  });

  it('does not expose hashes or passwords in the credential error', async () => {
    mocks.findLoginAccounts.mockReset();
    mocks.findLoginAccounts.mockResolvedValueOnce({ kind: 'none' });
    const error = await caught(authenticatePlatformAccount({ loginIdentifier: IDENTIFIER, password: PASSWORD }));
    expect(error.message).toBe('Invalid platform credentials.');
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain(HASH);
  });
});
