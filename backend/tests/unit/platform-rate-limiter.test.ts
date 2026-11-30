import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

const SECRET = 'FAKE-platform-rate-limit-secret-at-least-32-bytes';

let module: typeof import('../../src/modules/platform-auth/platform-rate-limiter.js');

beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('CORS_ORIGIN', 'http://localhost:3000');
  vi.stubEnv('JWT_SECRET', 'FAKE-tenant-jwt-secret-at-least-32-bytes');
  vi.stubEnv('PLATFORM_JWT_SECRET', 'FAKE-platform-jwt-secret-at-least-32-bytes');
  vi.stubEnv('PLATFORM_RATE_LIMIT_HMAC_SECRET', SECRET);
  vi.stubEnv('DB_NAME', 'fake_db');
  vi.stubEnv('DB_APP_USER', 'fake_app');
  vi.stubEnv('DB_APP_PASSWORD', 'FAKE-db-password');
  vi.stubEnv('S3_BUCKET', 'fake-bucket');
  vi.stubEnv('REDIS_PASSWORD', '');
  module = await import('../../src/modules/platform-auth/platform-rate-limiter.js');
});

function fakeRequest(ip: string): Request {
  return { socket: { remoteAddress: ip } } as unknown as Request;
}

function fakeResponse(): Response {
  const headers = new Map<string, string>();
  return {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
  } as unknown as Response;
}

describe('platform Redis rate limiter', () => {
  it('normalizes login identifiers before HMAC key construction', () => {
    expect(module.normalizePlatformLoginIdentifier('  ADMIN.User@Example.COM  '))
      .toBe('admin.user@example.com');
    expect(module.platformIdentifierKey('  ADMIN.User@Example.COM  ', SECRET))
      .toBe(module.platformIdentifierKey('admin.user@example.com', SECRET));
  });

  it('uses HMAC-protected keys and dedicated namespaces', () => {
    const ipKey = module.platformIpKey('203.0.113.10', SECRET);
    const identifierKey = module.platformIdentifierKey('admin@example.test', SECRET);

    expect(ipKey).not.toContain('203.0.113.10');
    expect(identifierKey).not.toContain('admin@example.test');
    expect(module.IP_STORE_PREFIX).toBe('aicall:platform-auth:ip:');
    expect(module.FAILED_IDENTIFIER_STORE_PREFIX).toBe('aicall:platform-auth:failed-id:');
  });

  it('enforces the 10-request IP limit and adds safe 429 handling', async () => {
    const middleware = module.createPlatformIpRateLimitMiddleware(async () => ({
      allowed: false,
      resetTime: new Date(Date.now() + 60_000),
    }));
    const next = vi.fn() as NextFunction;
    await middleware(fakeRequest('203.0.113.10'), fakeResponse(), next);

    expect(next).toHaveBeenCalledTimes(1);
    const error = next.mock.calls[0]?.[0] as Error & { statusCode?: number; code?: string };
    expect(error.statusCode).toBe(429);
    expect(error.code).toBe('TOO_MANY_REQUESTS');
  });

  it('fails closed with 503 when Redis-backed checking is unavailable', async () => {
    const middleware = module.createPlatformIpRateLimitMiddleware(async () => {
      throw new module.PlatformRateLimitUnavailableError();
    });
    const next = vi.fn() as NextFunction;
    await middleware(fakeRequest('203.0.113.10'), fakeResponse(), next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect((next.mock.calls[0]?.[0] as Error).name).toBe('ServiceUnavailableError');
  });

  it('exposes the approved IP and failed-login identifier limits', () => {
    expect(module.PLATFORM_IP_LIMIT).toBe(10);
    expect(module.PLATFORM_IP_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(module.PLATFORM_FAILED_IDENTIFIER_LIMIT).toBe(5);
    expect(module.PLATFORM_FAILED_IDENTIFIER_WINDOW_MS).toBe(15 * 60 * 1000);
  });
});
