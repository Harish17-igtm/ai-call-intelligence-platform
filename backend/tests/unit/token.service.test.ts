/**
 * Unit tests for the tenant access-token service.
 * Fabricated secrets and identities only. No database, network or .env access: the
 * environment for this test process is set with vi.stubEnv before the service is loaded.
 */
import { randomUUID } from 'node:crypto';
import { SignJWT, UnsecuredJWT, decodeJwt, decodeProtectedHeader } from 'jose';
import type { JWTPayload } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SECRET = 'FAKE-unit-test-signing-secret-do-not-use-anywhere-0001';
const WRONG_SECRET = 'FAKE-unit-test-wrong-signing-secret-do-not-use-9999';
const USER_ID = '4242';
const ORG_ID = 'TEST_ORG_FAKE_01';
const ROLE = 'EMPLOYEE';

type TokenService = typeof import('../../src/modules/auth/token.service.js');
let svc: TokenService;

beforeAll(async () => {
  const fabricatedEnvironment: Record<string, string> = {
    NODE_ENV: 'test',
    CORS_ORIGIN: 'http://localhost:3000',
    JWT_SECRET: SECRET,
    JWT_ACCESS_EXPIRES_IN: '15m',
    JWT_REFRESH_EXPIRES_IN: '7d',
    DB_NAME: 'fake_db_name',
    DB_APP_USER: 'fake_app_user',
    DB_APP_PASSWORD: 'FAKE-db-password',
    S3_BUCKET: 'fake-bucket',
    S3_ENDPOINT: '',
    S3_ACCESS_KEY: '',
    S3_SECRET_KEY: '',
    DB_PLATFORM_USER: '',
    DB_PLATFORM_PASSWORD: '',
    REDIS_PASSWORD: '',
  };
  for (const [name, value] of Object.entries(fabricatedEnvironment)) {
    vi.stubEnv(name, value);
  }
  svc = await import('../../src/modules/auth/token.service.js');
});

const now = (): number => Math.floor(Date.now() / 1000);
const keyOf = (secret: string): Uint8Array => new TextEncoder().encode(secret);

/** Valid claims for hand-made tokens; individual claims can be replaced or removed (undefined). */
function claims(overrides: Record<string, unknown> = {}): JWTPayload {
  const issuedAt = now();
  const base: Record<string, unknown> = {
    iss: 'ai-call-intelligence-api',
    aud: 'ai-call-tenant-api',
    sub: USER_ID,
    org: ORG_ID,
    role: ROLE,
    iat: issuedAt,
    exp: issuedAt + 900,
    jti: randomUUID(),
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

/** Signs arbitrary claims/headers directly with jose (bypassing the service) to test rejection. */
async function forge(
  payload: JWTPayload,
  options: { secret?: string; alg?: string; header?: Record<string, unknown> } = {},
): Promise<string> {
  const alg = options.alg ?? 'HS256';
  const header = options.header ?? { alg, typ: 'at+jwt' };
  return new SignJWT(payload).setProtectedHeader({ alg, ...header }).sign(keyOf(options.secret ?? SECRET));
}

async function expectRejected(token: string, reason: 'expired' | 'invalid' = 'invalid'): Promise<void> {
  const error = await svc.verifyTenantAccessToken(token).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(svc.InvalidAccessTokenError);
  expect(error instanceof svc.InvalidAccessTokenError ? error.reason : undefined).toBe(reason);
}

describe('token.service: creation', () => {
  it('creates a tenant token that verifies, with the approved header and claims', async () => {
    const issued = await svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: ROLE });
    expect(typeof issued.token).toBe('string');

    const header = decodeProtectedHeader(issued.token);
    expect(header).toEqual({ alg: 'HS256', typ: 'at+jwt' });

    const payload = decodeJwt(issued.token);
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'org', 'role', 'sub']);
    expect(payload.iss).toBe('ai-call-intelligence-api');
    expect(payload.aud).toBe('ai-call-tenant-api');
    expect(payload.sub).toBe(USER_ID);
    expect(payload['org']).toBe(ORG_ID);
    expect(payload['role']).toBe(ROLE);
    expect(payload.jti).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(payload.jti).toBe(issued.tokenId);
    expect(payload.exp).toBe(issued.expiresAt);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(15 * 60); // validated 15m setting

    const verified = await svc.verifyTenantAccessToken(issued.token);
    expect(verified).toEqual({
      userId: USER_ID,
      organizationId: ORG_ID,
      roleCode: ROLE,
      tokenId: issued.tokenId,
      issuedAt: payload.iat,
      expiresAt: payload.exp,
    });
  });

  it('uses a different jti for every token', async () => {
    const first = await svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: ROLE });
    const second = await svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: ROLE });
    expect(first.tokenId).not.toBe(second.tokenId);
  });

  it('accepts the largest BIGINT user id', async () => {
    const issued = await svc.createTenantAccessToken({
      userId: '9223372036854775807',
      organizationId: ORG_ID,
      roleCode: ROLE,
    });
    await expect(svc.verifyTenantAccessToken(issued.token)).resolves.toMatchObject({ userId: '9223372036854775807' });
  });

  it('never issues a token for SUPER_ADMIN', async () => {
    await expect(
      svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: 'SUPER_ADMIN' }),
    ).rejects.toBeInstanceOf(svc.InvalidTokenSubjectError);
  });

  it.each(['', '0', '-1', '01', '12a', ' 42', '42 ', '1.5', '9223372036854775808'])(
    'rejects invalid user id %j',
    async (userId) => {
      await expect(svc.createTenantAccessToken({ userId, organizationId: ORG_ID, roleCode: ROLE })).rejects.toBeInstanceOf(
        svc.InvalidTokenSubjectError,
      );
    },
  );

  it.each(['', ' TEST_ORG', 'TEST_ORG ', 'X'.repeat(51)])('rejects invalid organization id %j', async (organizationId) => {
    await expect(svc.createTenantAccessToken({ userId: USER_ID, organizationId, roleCode: ROLE })).rejects.toBeInstanceOf(
      svc.InvalidTokenSubjectError,
    );
  });

  it.each([
    ['NUL', 'ORG\u0000A'],
    ['TAB', 'ORG\tA'],
    ['LF', 'ORG\nA'],
    ['CR', 'ORG\rA'],
    ['DEL', 'ORG\u007FA'],
    ['NEL', 'ORG\u0085A'],
    ['U+009F', 'ORG\u009FA'],
    ['an unpaired surrogate', 'ORG\uD800A'],
  ])('G7: rejects an organization id containing %s', async (_label, organizationId) => {
    await expect(svc.createTenantAccessToken({ userId: USER_ID, organizationId, roleCode: ROLE })).rejects.toBeInstanceOf(
      svc.InvalidTokenSubjectError,
    );
  });

  it('G7: still issues and verifies tokens for organization ids with non-ASCII letters', async () => {
    const organizationId = 'ÖRG_東京_Ünïcödé';
    const issued = await svc.createTenantAccessToken({ userId: USER_ID, organizationId, roleCode: ROLE });
    await expect(svc.verifyTenantAccessToken(issued.token)).resolves.toMatchObject({ organizationId });
  });

  it.each(['', 'employee', 'EMPLOYEE ROLE', '1EMPLOYEE', 'E'.repeat(51)])('rejects invalid role code %j', async (roleCode) => {
    await expect(svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode })).rejects.toBeInstanceOf(
      svc.InvalidTokenSubjectError,
    );
  });
});

describe('token.service: verification', () => {
  it('treats the role claim as informational: any well-formed tenant role verifies', async () => {
    const verified = await svc.verifyTenantAccessToken(await forge(claims({ role: 'SOME_FUTURE_ROLE' })));
    expect(verified.roleCode).toBe('SOME_FUTURE_ROLE');
  });

  it('accepts a token that expired within the 30 s clock tolerance', async () => {
    const issuedAt = now() - 890;
    await expect(
      svc.verifyTenantAccessToken(await forge(claims({ iat: issuedAt, exp: now() - 10 }))),
    ).resolves.toMatchObject({ userId: USER_ID });
  });

  it('rejects a token signed with the wrong secret', async () => {
    await expectRejected(await forge(claims(), { secret: WRONG_SECRET }));
  });

  it('rejects an expired token', async () => {
    const issuedAt = now() - 1000;
    await expectRejected(await forge(claims({ iat: issuedAt, exp: issuedAt + 900 })), 'expired');
  });

  it('rejects a token older than the 15-minute maximum age even if exp is in the future', async () => {
    await expectRejected(await forge(claims({ iat: now() - 20 * 60, exp: now() + 5 * 60 })), 'expired');
  });

  it('rejects a token whose exp is more than 15 minutes after iat', async () => {
    await expectRejected(await forge(claims({ exp: now() + 60 * 60 })));
  });

  it('rejects the wrong issuer', async () => {
    await expectRejected(await forge(claims({ iss: 'someone-else' })));
  });

  it('rejects the wrong audience and the platform audience', async () => {
    await expectRejected(await forge(claims({ aud: 'some-other-api' })));
    await expectRejected(await forge(claims({ aud: 'ai-call-platform-api' })));
    await expectRejected(await forge(claims({ aud: ['ai-call-tenant-api', 'ai-call-platform-api'] })));
  });

  it('rejects tokens signed with another algorithm, or unsigned', async () => {
    await expectRejected(await forge(claims(), { alg: 'HS512' }));
    await expectRejected(await forge(claims(), { alg: 'HS384' }));
    await expectRejected(new UnsecuredJWT(claims()).encode());
  });

  it.each(['sub', 'org', 'role', 'iat', 'exp', 'jti', 'iss', 'aud'])('rejects a token missing %s', async (claim) => {
    await expectRejected(await forge(claims({ [claim]: undefined })));
  });

  it('rejects unexpected extra claims and header parameters', async () => {
    await expectRejected(await forge(claims({ platform: true })));
    await expectRejected(await forge(claims({ nbf: now() - 60 })));
    await expectRejected(await forge(claims(), { header: { alg: 'HS256', typ: 'at+jwt', kid: 'k1' } }));
  });

  it('rejects the wrong or missing typ', async () => {
    await expectRejected(await forge(claims(), { header: { alg: 'HS256', typ: 'JWT' } }));
    await expectRejected(await forge(claims(), { header: { alg: 'HS256', typ: 'application/at+jwt' } }));
    await expectRejected(await forge(claims(), { header: { alg: 'HS256' } }));
  });

  it('rejects SUPER_ADMIN and malformed role claims', async () => {
    await expectRejected(await forge(claims({ role: 'SUPER_ADMIN' })));
    await expectRejected(await forge(claims({ role: 'employee' })));
    await expectRejected(await forge(claims({ role: 7 })));
  });

  it('rejects invalid subject and organization claims', async () => {
    for (const sub of ['0', '-5', 'abc', '01', '9223372036854775808']) {
      await expectRejected(await forge(claims({ sub })));
    }
    for (const org of ['', ' ORG', 'ORG ', 'X'.repeat(51), 12]) {
      await expectRejected(await forge(claims({ org })));
    }
  });

  it('G7: rejects correctly signed organization claims with control characters or malformed UTF-16', async () => {
    for (const org of ['ORG\u0000A', 'ORG\tA', 'ORG\nA', 'ORG\u007FA', 'ORG\u0085A', 'ORG\u009FA', 'ORG\uDC00A']) {
      await expectRejected(await forge(claims({ org })));
    }
  });

  it('rejects an invalid jti', async () => {
    await expectRejected(await forge(claims({ jti: 'not-a-uuid' })));
    await expectRejected(await forge(claims({ jti: '00000000-0000-1000-8000-000000000000' }))); // not version 4
  });

  it('rejects malformed tokens', async () => {
    const valid = (await svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: ROLE })).token;
    const [h, p, s] = valid.split('.');
    const tamperedPayload = Buffer.from(JSON.stringify({ ...decodeJwt(valid), org: 'OTHER_ORG' })).toString('base64url');
    for (const bad of ['', 'abc', 'a.b.c', `${h}.${p}`, `${h}.${tamperedPayload}.${s}`, 'x'.repeat(5000)]) {
      await expectRejected(bad);
    }
  });
});

describe('token.service: no leakage', () => {
  const captured: string[] = [];
  const record = (...args: unknown[]): void => {
    captured.push(args.map((arg) => String(arg)).join(' '));
  };

  beforeEach(() => {
    captured.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      record(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      record(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(record);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never exposes tokens, secrets or claim values in errors or output', async () => {
    const issued = await svc.createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: ROLE });
    const wrongSecretToken = await forge(claims(), { secret: WRONG_SECRET });
    const expiredToken = await forge(claims({ iat: now() - 2000, exp: now() - 1000 }));
    const platformToken = await forge(claims({ aud: 'ai-call-platform-api' }));

    const errors: unknown[] = [];
    for (const token of [wrongSecretToken, expiredToken, platformToken, `${issued.token}x`]) {
      errors.push(await svc.verifyTenantAccessToken(token).then(() => undefined, (caught: unknown) => caught));
    }
    errors.push(
      await svc
        .createTenantAccessToken({ userId: USER_ID, organizationId: ORG_ID, roleCode: 'SUPER_ADMIN' })
        .then(() => undefined, (caught: unknown) => caught),
    );

    const sensitive = [SECRET, WRONG_SECRET, issued.token, wrongSecretToken, expiredToken, platformToken, ORG_ID];
    for (const error of errors) {
      expect(error).toBeInstanceOf(Error);
      const text = error instanceof Error ? `${error.name} ${error.message} ${String(error.stack)} ${JSON.stringify(error)}` : '';
      for (const value of sensitive) {
        expect(text).not.toContain(value);
      }
    }
    expect(captured).toHaveLength(0);
  });
});
