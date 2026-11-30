/** Platform-only JWT issuance and verification. Tenant token code remains independent. */
import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { JWTHeaderParameters, JWTPayload } from 'jose';
import { isValidUserId } from '../../common/tenant-identifiers.js';
import { getEnvironment } from '../../config/environment.js';

export const PLATFORM_TOKEN_ISSUER = 'ai-call-intelligence-platform';
export const PLATFORM_TOKEN_AUDIENCE = 'ai-call-platform-api';
export const PLATFORM_TOKEN_TYPE = 'pat+jwt';
export const MAX_PLATFORM_TOKEN_AGE_SECONDS = 15 * 60;
const SIGNING_ALGORITHM = 'HS256';
const MAX_TOKEN_LENGTH = 4096;
const MIN_SECRET_BYTES = 32;
const CLOCK_TOLERANCE_SECONDS = 30;
const ALLOWED_HEADER_KEYS: ReadonlySet<string> = new Set(['alg', 'typ']);
const ALLOWED_CLAIMS: ReadonlySet<string> = new Set(['iss', 'aud', 'sub', 'iat', 'exp', 'jti']);
const REQUIRED_CLAIMS = ['iss', 'aud', 'sub', 'iat', 'exp', 'jti'];
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class PlatformTokenConfigurationError extends Error {
  constructor() {
    super('Platform token configuration is not available.');
    this.name = 'PlatformTokenConfigurationError';
  }
}

export class InvalidPlatformTokenError extends Error {
  constructor() {
    super('The platform access token is invalid or has expired.');
    this.name = 'InvalidPlatformTokenError';
  }
}

export interface IssuedPlatformToken {
  readonly token: string;
  readonly tokenId: string;
  readonly expiresAt: number;
}

export interface PlatformTokenClaims {
  readonly userId: string;
  readonly tokenId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

function signingKey(): Uint8Array {
  const environment = getEnvironment();
  const secret = environment.auth.platformJwtSecret;
  if (
    typeof secret !== 'string' ||
    new TextEncoder().encode(secret).byteLength < MIN_SECRET_BYTES ||
    secret === environment.auth.jwtSecret
  ) {
    throw new PlatformTokenConfigurationError();
  }
  return new TextEncoder().encode(secret);
}

function validSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export async function createPlatformAccessToken(userId: string): Promise<IssuedPlatformToken> {
  if (!isValidUserId(userId)) {
    throw new PlatformTokenConfigurationError();
  }
  const key = signingKey();
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + MAX_PLATFORM_TOKEN_AGE_SECONDS;
  const tokenId = randomUUID();
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: SIGNING_ALGORITHM, typ: PLATFORM_TOKEN_TYPE })
    .setIssuer(PLATFORM_TOKEN_ISSUER)
    .setAudience(PLATFORM_TOKEN_AUDIENCE)
    .setSubject(userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .setJti(tokenId)
    .sign(key);
  return { token, tokenId, expiresAt };
}

export async function verifyPlatformAccessToken(token: string): Promise<PlatformTokenClaims> {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw new InvalidPlatformTokenError();
  }
  const key = signingKey();
  let payload: JWTPayload;
  let header: JWTHeaderParameters;
  try {
    const result = await jwtVerify(token, key, {
      algorithms: [SIGNING_ALGORITHM],
      issuer: PLATFORM_TOKEN_ISSUER,
      audience: PLATFORM_TOKEN_AUDIENCE,
      typ: PLATFORM_TOKEN_TYPE,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      maxTokenAge: MAX_PLATFORM_TOKEN_AGE_SECONDS,
      requiredClaims: REQUIRED_CLAIMS,
    });
    payload = result.payload;
    header = result.protectedHeader;
  } catch {
    // Do not retain jose errors: they can include attacker-controlled token details.
    throw new InvalidPlatformTokenError();
  }

  const { sub, aud, iat, exp, jti } = payload;
  if (
    !Object.keys(header).every((name) => ALLOWED_HEADER_KEYS.has(name)) ||
    header.typ !== PLATFORM_TOKEN_TYPE ||
    !Object.keys(payload).every((name) => ALLOWED_CLAIMS.has(name)) ||
    aud !== PLATFORM_TOKEN_AUDIENCE ||
    !isValidUserId(sub) ||
    !validSeconds(iat) ||
    !validSeconds(exp) ||
    exp <= iat ||
    exp - iat > MAX_PLATFORM_TOKEN_AGE_SECONDS ||
    typeof jti !== 'string' ||
    !UUID_V4_PATTERN.test(jti)
  ) {
    throw new InvalidPlatformTokenError();
  }
  return { userId: sub, tokenId: jti, issuedAt: iat, expiresAt: exp };
}
