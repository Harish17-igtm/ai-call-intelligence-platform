/** Isolated Super Admin credential authentication; no HTTP route is registered. */
import { AccountLookupInputError, findLoginAccounts, type LoginAccount } from '../auth/account-lookup.service.js';
import { InvalidPasswordError, MAX_PASSWORD_BYTES } from '../auth/password.service.js';
import { MAX_LOGIN_IDENTIFIER_LENGTH } from '../auth/account-lookup.service.js';
import { createPlatformAccessToken, PlatformTokenConfigurationError } from './platform-token.service.js';
import { verifyPlatformPassword, PlatformPasswordVerificationError } from './platform-password-verification.js';
import {
  checkPlatformFailedIdentifierLimit,
  PlatformRateLimitUnavailableError,
  recordPlatformFailedLogin,
} from './platform-rate-limiter.js';

const INVALID_CREDENTIALS_MESSAGE = 'Invalid platform credentials.';

export class InvalidPlatformCredentialsError extends Error {
  constructor() {
    super(INVALID_CREDENTIALS_MESSAGE);
    this.name = 'InvalidPlatformCredentialsError';
  }
}

export class PlatformAuthenticationUnavailableError extends Error {
  constructor() {
    super('Platform authentication is temporarily unavailable.');
    this.name = 'PlatformAuthenticationUnavailableError';
  }
}

export class PlatformRateLimitExceededError extends Error {
  constructor() {
    super('Too many platform login attempts.');
    this.name = 'PlatformRateLimitExceededError';
  }
}

export interface PlatformLoginInput {
  readonly loginIdentifier: string;
  readonly password: string;
}

export interface PlatformLoginResult {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresAt: number;
}

function isEligibleAccount(account: LoginAccount): boolean {
  return account.roleCode === 'SUPER_ADMIN' && account.organizationId === null && account.userStatus === 'active';
}

function unchangedAccount(first: LoginAccount, current: LoginAccount): boolean {
  return (
    first.userId === current.userId &&
    first.roleCode === current.roleCode &&
    first.organizationId === current.organizationId &&
    first.userStatus === current.userStatus &&
    first.passwordHash === current.passwordHash
  );
}

async function rejectWithDummy(password: string): Promise<never> {
  try {
    await verifyPlatformPassword(password, null);
  } catch (error: unknown) {
    if (error instanceof InvalidPasswordError) throw new InvalidPlatformCredentialsError();
    throw new PlatformAuthenticationUnavailableError();
  }
  throw new InvalidPlatformCredentialsError();
}

function acceptableLoginIdentifier(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\u0000')) return false;
  return [...value].length <= MAX_LOGIN_IDENTIFIER_LENGTH;
}

async function authenticatePlatformAccountInternal(input: PlatformLoginInput): Promise<PlatformLoginResult> {
  if (
    typeof input !== 'object' ||
    input === null ||
    typeof input.loginIdentifier !== 'string' ||
    typeof input.password !== 'string' ||
    input.password.length === 0 ||
    Buffer.byteLength(input.password, 'utf8') > MAX_PASSWORD_BYTES
  ) {
    throw new InvalidPlatformCredentialsError();
  }

  let firstLookup: Awaited<ReturnType<typeof findLoginAccounts>>;
  try {
    firstLookup = await findLoginAccounts({ loginIdentifier: input.loginIdentifier, organizationCode: null });
  } catch (error: unknown) {
    if (error instanceof AccountLookupInputError) throw new InvalidPlatformCredentialsError();
    throw new PlatformAuthenticationUnavailableError();
  }

  if (firstLookup.kind !== 'single') return rejectWithDummy(input.password);
  const account = firstLookup.account;
  if (!isEligibleAccount(account)) return rejectWithDummy(input.password);

  let passwordResult: Awaited<ReturnType<typeof verifyPlatformPassword>>;
  try {
    passwordResult = await verifyPlatformPassword(input.password, account.passwordHash);
  } catch (error: unknown) {
    if (error instanceof InvalidPasswordError) throw new InvalidPlatformCredentialsError();
    if (error instanceof PlatformPasswordVerificationError) throw new PlatformAuthenticationUnavailableError();
    throw new PlatformAuthenticationUnavailableError();
  }
  if (passwordResult !== 'match') throw new InvalidPlatformCredentialsError();

  let secondLookup: Awaited<ReturnType<typeof findLoginAccounts>>;
  try {
    secondLookup = await findLoginAccounts({ loginIdentifier: input.loginIdentifier, organizationCode: null });
  } catch (error: unknown) {
    if (error instanceof AccountLookupInputError) throw new InvalidPlatformCredentialsError();
    throw new PlatformAuthenticationUnavailableError();
  }
  if (secondLookup.kind !== 'single' || !isEligibleAccount(secondLookup.account) || !unchangedAccount(account, secondLookup.account)) {
    throw new InvalidPlatformCredentialsError();
  }

  try {
    const token = await createPlatformAccessToken(account.userId);
    return { accessToken: token.token, tokenType: 'Bearer', expiresAt: token.expiresAt };
  } catch (error: unknown) {
    if (error instanceof PlatformTokenConfigurationError) throw new PlatformAuthenticationUnavailableError();
    throw new PlatformAuthenticationUnavailableError();
  }
}

export async function authenticatePlatformAccount(input: PlatformLoginInput): Promise<PlatformLoginResult> {
  if (
    typeof input !== 'object' ||
    input === null ||
    !acceptableLoginIdentifier(input.loginIdentifier) ||
    typeof input.password !== 'string' ||
    input.password.length === 0 ||
    Buffer.byteLength(input.password, 'utf8') > MAX_PASSWORD_BYTES
  ) {
    throw new InvalidPlatformCredentialsError();
  }

  try {
    const identifierLimit = await checkPlatformFailedIdentifierLimit(input.loginIdentifier);
    if (!identifierLimit.allowed) {
      throw new PlatformRateLimitExceededError();
    }
  } catch (error: unknown) {
    if (error instanceof PlatformRateLimitExceededError) throw error;
    if (error instanceof PlatformRateLimitUnavailableError) throw new PlatformAuthenticationUnavailableError();
    throw new PlatformAuthenticationUnavailableError();
  }

  try {
    return await authenticatePlatformAccountInternal(input);
  } catch (error: unknown) {
    if (error instanceof InvalidPlatformCredentialsError) {
      try {
        await recordPlatformFailedLogin(input.loginIdentifier);
      } catch (recordError: unknown) {
        if (recordError instanceof PlatformRateLimitUnavailableError) {
          throw new PlatformAuthenticationUnavailableError();
        }
        throw new PlatformAuthenticationUnavailableError();
      }
    }
    throw error;
  }
}
