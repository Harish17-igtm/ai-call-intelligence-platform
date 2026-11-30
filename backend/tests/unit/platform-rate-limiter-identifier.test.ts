/**
 * The failed-attempt-per-identifier check, driven through a scripted store. Regression test for a defect found by the end-to-end rehearsal
 * against a REAL Redis: for an identifier that has no counter yet, rate-limit-redis reports totalHits = NaN (Redis answers nil inside the
 * Lua reply), and the check treated NaN as "over the limit", so every platform login was refused with 429. No database, network or .env access.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), increment: vi.fn() }));
vi.mock('rate-limit-redis', () => ({
  RedisStore: class {
    init = async (): Promise<void> => undefined;
    get = (key: string) => mocks.get(key);
    increment = (key: string) => mocks.increment(key);
  },
}));
vi.mock('../../src/config/redis.js', () => ({ ensureRedisReady: async (): Promise<void> => undefined, getRedisClient: () => ({}) }));

let limiter: typeof import('../../src/modules/platform-auth/platform-rate-limiter.js');

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    NODE_ENV: 'test', CORS_ORIGIN: 'http://localhost:3000', JWT_SECRET: 'FAKE-tenant-jwt-secret-at-least-32-bytes',
    PLATFORM_JWT_SECRET: 'FAKE-platform-jwt-secret-at-least-32-bytes', PLATFORM_RATE_LIMIT_HMAC_SECRET: 'FAKE-platform-rate-limit-secret-at-least-32-bytes',
    DB_NAME: 'fake_db', DB_APP_USER: 'fake_app', DB_APP_PASSWORD: 'FAKE-db-password', S3_BUCKET: 'fake-bucket', REDIS_PASSWORD: '',
  })) vi.stubEnv(name, value);
  limiter = await import('../../src/modules/platform-auth/platform-rate-limiter.js');
});
beforeEach(() => { mocks.get.mockReset(); mocks.increment.mockReset(); });

const record = (totalHits: number, resetInMs: number) => ({ totalHits, resetTime: new Date(Date.now() + resetInMs) });

describe('checkPlatformFailedIdentifierLimit', () => {
  it('allows an identifier that has no counter (store reports undefined)', async () => {
    mocks.get.mockResolvedValue(undefined);
    expect(await limiter.checkPlatformFailedIdentifierLimit('a@example.test')).toEqual({ allowed: true });
  });

  it('allows an identifier whose key does not exist: the real store reports NaN hits with an already-expired reset time', async () => {
    mocks.get.mockResolvedValue(record(Number.NaN, -2));
    expect(await limiter.checkPlatformFailedIdentifierLimit('a@example.test')).toEqual({ allowed: true });
  });

  it('keeps an unreadable counter with a LIVE reset time blocked (fail closed)', async () => {
    mocks.get.mockResolvedValue(record(Number.NaN, 60_000));
    expect((await limiter.checkPlatformFailedIdentifierLimit('a@example.test')).allowed).toBe(false);
  });

  it.each([[0, true], [1, true], [4, true], [5, false], [6, false], [500, false]])('with %i recorded failures allowed = %s', async (hits, allowed) => {
    mocks.get.mockResolvedValue(record(hits, 60_000));
    expect((await limiter.checkPlatformFailedIdentifierLimit('a@example.test')).allowed).toBe(allowed);
  });

  it('fails safe (unavailable, never allowed) when the store errors', async () => {
    mocks.get.mockRejectedValue(new Error('connection lost'));
    await expect(limiter.checkPlatformFailedIdentifierLimit('a@example.test')).rejects.toBeInstanceOf(limiter.PlatformRateLimitUnavailableError);
  });

  it('keys the counter by the HMAC of the normalized identifier, never the identifier itself', async () => {
    mocks.get.mockResolvedValue(undefined);
    await limiter.checkPlatformFailedIdentifierLimit('  A@Example.TEST ');
    const key = String(mocks.get.mock.calls[0]?.[0]);
    expect(key).toBe(limiter.platformIdentifierKey('a@example.test', 'FAKE-platform-rate-limit-secret-at-least-32-bytes'));
    expect(key).not.toContain('example');
  });
});
