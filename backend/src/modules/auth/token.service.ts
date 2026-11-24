/**
 * Tenant access tokens (Phase 2, Checkpoint 2.4).
 *
 * Owner-approved design (J-1 to J-8): JWT is the project's implementation choice for the
 * SRS security requirements; the SRS itself does not mandate JWT.
 *
 * - Signing: HS256 with the existing, validated JWT_SECRET (jose library).
 * - Header: { alg: 'HS256', typ: 'at+jwt' }.
 * - Claims: iss, aud (tenant audience only), sub (users.user_id), org (organization id),
 *   role (role_code, INFORMATIONAL ONLY), iat, exp, jti (random UUID). Nothing else.
 * - Lifetime: the validated JWT_ACCESS_EXPIRES_IN setting, which must not exceed the
 *   approved maximum token age of 15 minutes. Verification allows 30 s clock tolerance.
 *
 * Scope and limits of this module:
 * - TENANT tokens only. SUPER_ADMIN never receives a token here, and platform audiences
 *   are never accepted. A future platform path must use its own audience AND its own
 *   signing secret; nothing here can sign or verify platform tokens.
 * - It does NOT check the database. Whether the user, role and organization are still
 *   active, and which role is authoritative, must be checked per request by the future
 *   authentication middleware. The `role` claim must never be used for authorization.
 * - It never logs, and its errors never contain tokens, claims or secrets.
 */
import { randomUUID } from 'node:crypto';
import { SignJWT, errors as joseErrors, jwtVerify } from 'jose';
import type { JWTHeaderParameters, JWTPayload } from 'jose';
import { isValidOrganizationId, isValidUserId } from '../../common/tenant-identifiers.js';
import { getEnvironment } from '../../config/environment.js';

// ---------------------------------------------------------------------------
// Approved constants
// ---------------------------------------------------------------------------

export const TOKEN_ISSUER = 'ai-call-intelligence-api';
export const TENANT_AUDIENCE = 'ai-call-tenant-api';
export const ACCESS_TOKEN_TYPE = 'at+jwt';
const SIGNING_ALGORITHM = 'HS256';

/** Approved maximum access-token age (15 minutes). */
export const MAX_ACCESS_TOKEN_AGE_SECONDS = 15 * 60;
/** Approved clock tolerance for exp / iat checks. */
export const CLOCK_TOLERANCE_SECONDS = 30;

/** Upper bound on the compact token length accepted for verification. */
const MAX_TOKEN_LENGTH = 4096;
/** HS256 needs a key of at least 256 bits. */
const MIN_SECRET_BYTES = 32;

/** Only these header parameters and claims may appear; anything else is rejected. */
const ALLOWED_HEADER_KEYS: ReadonlySet<string> = new Set(['alg', 'typ']);
const ALLOWED_CLAIMS: ReadonlySet<string> = new Set(['iss', 'aud', 'sub', 'org', 'role', 'iat', 'exp', 'jti']);
const REQUIRED_CLAIMS = ['iss', 'aud', 'sub', 'org', 'role', 'iat', 'exp', 'jti'];

// User and organization ids follow the shared tenant identifier rules
// (src/common/tenant-identifiers.ts), exactly as withTenantTransaction does.

/** roles.role_code is VARCHAR(50); codes are upper-case words joined by underscores. */
const ROLE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,49}$/;
const PLATFORM_ROLE_CODE = 'SUPER_ADMIN';

/** jti values are random (version 4) UUIDs from crypto.randomUUID(). */
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------
// Types and errors
// ---------------------------------------------------------------------------

/** Identity for a new tenant token. MUST come from a verified login, never from a request. */
export interface TenantTokenSubject {
  readonly userId: string;
  readonly organizationId: string;
  readonly roleCode: string;
}

/** A newly issued tenant access token. */
export interface IssuedTenantAccessToken {
  readonly token: string;
  readonly tokenId: string;
  readonly expiresAt: number;
}

/** Validated claims of a tenant access token. `roleCode` is informational only. */
export interface TenantAccessTokenClaims {
  readonly userId: string;
  readonly organizationId: string;
  readonly roleCode: string;
  readonly tokenId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** The identity given for token creation is invalid or not allowed (for example SUPER_ADMIN). */
export class InvalidTokenSubjectError extends Error {
  constructor() {
    super('The token subject is not valid for a tenant access token.');
    this.name = 'InvalidTokenSubjectError';
  }
}

/** The token configuration cannot produce approved tokens (secret too short, lifetime too long). */
export class TokenConfigurationError extends Error {
  constructor() {
    super('The access-token configuration is not valid.');
    this.name = 'TokenConfigurationError';
  }
}

/**
 * Verification failed. Safe to translate to HTTP 401. The message is fixed; `reason` is
 * only a category ('expired' or 'invalid') and never contains token contents.
 */
export class InvalidAccessTokenError extends Error {
  readonly reason: 'expired' | 'invalid';

  constructor(reason: 'expired' | 'invalid') {
    super('The access token is invalid or has expired.');
    this.name = 'InvalidAccessTokenError';
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const isTenantRoleCode = (value: unknown): value is string =>
  typeof value === 'string' && ROLE_CODE_PATTERN.test(value) && value !== PLATFORM_ROLE_CODE;

const isUuidV4 = (value: unknown): value is string => typeof value === 'string' && UUID_V4_PATTERN.test(value);

const isWholeSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function signingKey(): Uint8Array {
  const key = new TextEncoder().encode(getEnvironment().auth.jwtSecret);
  if (key.byteLength < MIN_SECRET_BYTES) {
    throw new TokenConfigurationError();
  }
  return key;
}

function accessTokenLifetimeSeconds(): number {
  const seconds = getEnvironment().auth.accessTokenTtlSeconds;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > MAX_ACCESS_TOKEN_AGE_SECONDS) {
    throw new TokenConfigurationError();
  }
  return seconds;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Creates a tenant access token for an identity established by a verified login.
 * Throws InvalidTokenSubjectError for an invalid identity or a SUPER_ADMIN role, and
 * TokenConfigurationError if the secret or lifetime configuration is not usable.
 */
export async function createTenantAccessToken(subject: TenantTokenSubject): Promise<IssuedTenantAccessToken> {
  if (
    !isValidUserId(subject.userId) ||
    !isValidOrganizationId(subject.organizationId) ||
    !isTenantRoleCode(subject.roleCode)
  ) {
    throw new InvalidTokenSubjectError();
  }
  const key = signingKey();
  const lifetime = accessTokenLifetimeSeconds();
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + lifetime;
  const tokenId = randomUUID();

  const token = await new SignJWT({ org: subject.organizationId, role: subject.roleCode })
    .setProtectedHeader({ alg: SIGNING_ALGORITHM, typ: ACCESS_TOKEN_TYPE })
    .setIssuer(TOKEN_ISSUER)
    .setAudience(TENANT_AUDIENCE)
    .setSubject(subject.userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .setJti(tokenId)
    .sign(key);

  return { token, tokenId, expiresAt };
}

/**
 * Verifies a tenant access token and returns only its validated claims.
 * Every failure throws InvalidAccessTokenError (reason 'expired' or 'invalid').
 *
 * This proves only that the token is authentic, current and well-formed. It does NOT
 * prove the user, role or organization is still active: that is the middleware's job.
 */
export async function verifyTenantAccessToken(token: string): Promise<TenantAccessTokenClaims> {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw new InvalidAccessTokenError('invalid');
  }
  const key = signingKey();

  let payload: JWTPayload;
  let header: JWTHeaderParameters;
  try {
    const result = await jwtVerify(token, key, {
      algorithms: [SIGNING_ALGORITHM],
      issuer: TOKEN_ISSUER,
      audience: TENANT_AUDIENCE,
      typ: ACCESS_TOKEN_TYPE,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      maxTokenAge: MAX_ACCESS_TOKEN_AGE_SECONDS,
      requiredClaims: REQUIRED_CLAIMS,
    });
    payload = result.payload;
    header = result.protectedHeader;
  } catch (error: unknown) {
    // The jose error (which may describe claim contents) is discarded.
    throw new InvalidAccessTokenError(error instanceof joseErrors.JWTExpired ? 'expired' : 'invalid');
  }

  // Strict shape checks on the verified token.
  const headerKeysAllowed = Object.keys(header).every((name) => ALLOWED_HEADER_KEYS.has(name));
  const claimKeysAllowed = Object.keys(payload).every((name) => ALLOWED_CLAIMS.has(name));
  const { sub, aud, jti, iat, exp } = payload;
  const org: unknown = payload['org'];
  const role: unknown = payload['role'];

  if (
    !headerKeysAllowed ||
    header.typ !== ACCESS_TOKEN_TYPE ||
    !claimKeysAllowed ||
    aud !== TENANT_AUDIENCE || // a single audience string only: arrays (e.g. tenant + platform) are rejected
    !isValidUserId(sub) ||
    !isValidOrganizationId(org) ||
    !isTenantRoleCode(role) ||
    !isUuidV4(jti) ||
    !isWholeSeconds(iat) ||
    !isWholeSeconds(exp) ||
    exp <= iat ||
    exp - iat > MAX_ACCESS_TOKEN_AGE_SECONDS
  ) {
    throw new InvalidAccessTokenError('invalid');
  }

  return { userId: sub, organizationId: org, roleCode: role, tokenId: jti, issuedAt: iat, expiresAt: exp };
}
