import { randomUUID } from 'node:crypto';
import { decodeJwt, decodeProtectedHeader, SignJWT } from 'jose';
import type { JWTPayload } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PLATFORM_SECRET = 'FAKE-platform-signing-secret-never-use-in-production-001';
const TENANT_SECRET = 'FAKE-tenant-signing-secret-never-use-in-production-002';
const ROTATED_SECRET = 'FAKE-rotated-platform-secret-never-use-in-production-003';
const USER_ID = '4242';
const now = (): number => Math.floor(Date.now() / 1000);
const keyOf = (secret: string): Uint8Array => new TextEncoder().encode(secret);

type PlatformTokens = typeof import('../../src/modules/platform-auth/platform-token.service.js');
type TenantTokens = typeof import('../../src/modules/auth/token.service.js');
let platform: PlatformTokens;
let tenant: TenantTokens;

const ENVIRONMENT: Record<string, string> = {
  NODE_ENV: 'test',
  CORS_ORIGIN: 'http://localhost:3000',
  JWT_SECRET: TENANT_SECRET,
  PLATFORM_JWT_SECRET: PLATFORM_SECRET,
  JWT_ACCESS_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  DB_NAME: 'fabricated_db',
  DB_APP_USER: 'fabricated_app_role',
  DB_APP_PASSWORD: 'FAKE-db-password-never-use',
  S3_BUCKET: 'fabricated-bucket',
};

beforeEach(async () => {
  vi.resetModules();
  for (const [name, value] of Object.entries(ENVIRONMENT)) vi.stubEnv(name, value);
  platform = await import('../../src/modules/platform-auth/platform-token.service.js');
  tenant = await import('../../src/modules/auth/token.service.js');
});

afterEach(() => vi.unstubAllEnvs());

function platformClaims(overrides: Record<string, unknown> = {}): JWTPayload {
  const iat = now();
  return {
    iss: platform.PLATFORM_TOKEN_ISSUER,
    aud: platform.PLATFORM_TOKEN_AUDIENCE,
    sub: USER_ID,
    iat,
    exp: iat + platform.MAX_PLATFORM_TOKEN_AGE_SECONDS,
    jti: randomUUID(),
    ...overrides,
  };
}

async function forge(
  payload: JWTPayload,
  options: { secret?: string; alg?: string; typ?: string } = {},
): Promise<string> {
  const alg = options.alg ?? 'HS256';
  return new SignJWT(payload)
    .setProtectedHeader({ alg, typ: options.typ ?? 'pat+jwt' })
    .sign(keyOf(options.secret ?? PLATFORM_SECRET));
}

describe('platform token service', () => {
  it('creates a strict platform token with no tenant claims and a maximum 15-minute lifetime', async () => {
    const issued = await platform.createPlatformAccessToken(USER_ID);
    const header = decodeProtectedHeader(issued.token);
    const payload = decodeJwt(issued.token);
    expect(header).toEqual({ alg: 'HS256', typ: 'pat+jwt' });
    expect(payload.iss).toBe('ai-call-intelligence-platform');
    expect(payload.aud).toBe('ai-call-platform-api');
    expect(payload.sub).toBe(USER_ID);
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'sub']);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(900);
    expect(issued.expiresAt).toBe(payload.exp);
    await expect(platform.verifyPlatformAccessToken(issued.token)).resolves.toEqual({
      userId: USER_ID,
      tokenId: issued.tokenId,
      issuedAt: payload.iat,
      expiresAt: payload.exp,
    });
  });

  it('rejects an invalid user ID at issuance', async () => {
    await expect(platform.createPlatformAccessToken('0')).rejects.toBeInstanceOf(platform.PlatformTokenConfigurationError);
  });

  it.each([
    ['wrong issuer', { iss: 'wrong-issuer' }],
    ['wrong audience', { aud: 'ai-call-tenant-api' }],
    ['expired token', { iat: now() - 1800, exp: now() - 900 }],
    ['lifetime over 15 minutes', { exp: now() + 902 }],
    ['organization claim', { org: 'tenant-org' }],
    ['extra claim', { email: 'not-allowed@example.invalid' }],
    ['missing jti', { jti: undefined }],
  ])('rejects %s', async (_label, overrides) => {
    const error = await platform.verifyPlatformAccessToken(await forge(platformClaims(overrides))).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(platform.InvalidPlatformTokenError);
  });

  it('rejects a wrong signature, unsupported algorithm, malformed token and wrong type', async () => {
    const valid = await platform.createPlatformAccessToken(USER_ID);
    const wrongSecret = await forge(platformClaims(), { secret: 'FAKE-different-secret-never-use' });
    const unsupportedAlgorithm = await forge(platformClaims(), { alg: 'HS384' });
    const wrongType = await forge(platformClaims(), { typ: 'at+jwt' });
    for (const token of [wrongSecret, unsupportedAlgorithm, wrongType, 'not.a.jwt']) {
      await expect(platform.verifyPlatformAccessToken(token)).rejects.toBeInstanceOf(platform.InvalidPlatformTokenError);
    }
    await expect(platform.verifyPlatformAccessToken(`${valid.token}x`)).rejects.toBeInstanceOf(platform.InvalidPlatformTokenError);
  });

  it('rejects tenant tokens and tenant verification rejects platform tokens', async () => {
    const platformToken = await platform.createPlatformAccessToken(USER_ID);
    const tenantToken = await tenant.createTenantAccessToken({
      userId: USER_ID,
      organizationId: 'tenant_org_01',
      roleCode: 'EMPLOYEE',
    });
    await expect(platform.verifyPlatformAccessToken(tenantToken.token)).rejects.toBeInstanceOf(platform.InvalidPlatformTokenError);
    await expect(tenant.verifyTenantAccessToken(platformToken.token)).rejects.toBeInstanceOf(tenant.InvalidAccessTokenError);
  });

  it('fails closed when the optional platform secret is missing', async () => {
    vi.stubEnv('PLATFORM_JWT_SECRET', '');
    vi.resetModules();
    platform = await import('../../src/modules/platform-auth/platform-token.service.js');
    await expect(platform.createPlatformAccessToken(USER_ID)).rejects.toBeInstanceOf(platform.PlatformTokenConfigurationError);
  });

  it('invalidates issued tokens after coordinated secret rotation', async () => {
    const issued = await platform.createPlatformAccessToken(USER_ID);
    vi.stubEnv('PLATFORM_JWT_SECRET', ROTATED_SECRET);
    vi.resetModules();
    platform = await import('../../src/modules/platform-auth/platform-token.service.js');
    await expect(platform.verifyPlatformAccessToken(issued.token)).rejects.toBeInstanceOf(platform.InvalidPlatformTokenError);
  });

  it('allows tenant startup without a platform secret and rejects reuse of the tenant secret', async () => {
    vi.resetModules();
    const environment = await import('../../src/config/environment.js');
    const withoutPlatformSecret = { ...ENVIRONMENT };
    delete withoutPlatformSecret.PLATFORM_JWT_SECRET;
    expect(environment.loadEnvironment(withoutPlatformSecret).auth.platformJwtSecret).toBeUndefined();
    expect(() => environment.loadEnvironment({ ...ENVIRONMENT, PLATFORM_JWT_SECRET: TENANT_SECRET })).toThrow(
      'PLATFORM_JWT_SECRET: must be different from JWT_SECRET',
    );
  });
});
