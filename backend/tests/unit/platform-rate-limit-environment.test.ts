import { describe, expect, it } from 'vitest';
import { loadEnvironment } from '../../src/config/environment.js';

const BASE = {
  NODE_ENV: 'production',
  CORS_ORIGIN: 'https://app.example.test',
  JWT_SECRET: 'FAKE-tenant-jwt-secret-at-least-32-bytes',
  PLATFORM_JWT_SECRET: 'FAKE-platform-jwt-secret-at-least-32-bytes',
  PLATFORM_RATE_LIMIT_HMAC_SECRET: 'FAKE-platform-rate-limit-hmac-secret-at-least-32-bytes',
  DB_NAME: 'fake_db',
  DB_APP_USER: 'fake_app',
  DB_APP_PASSWORD: 'FAKE-db-password',
  S3_BUCKET: 'fake-bucket',
  REDIS_PASSWORD: '',
  DB_SSL: 'true',
};

describe('platform rate-limit environment validation', () => {
  it('loads the dedicated HMAC secret in production', () => {
    expect(loadEnvironment(BASE).auth.platformRateLimitHmacSecret).toBe(BASE.PLATFORM_RATE_LIMIT_HMAC_SECRET);
  });

  it('requires the secret in production', () => {
    const withoutSecret = { ...BASE };
    delete (withoutSecret as Partial<typeof withoutSecret>).PLATFORM_RATE_LIMIT_HMAC_SECRET;
    expect(() => loadEnvironment(withoutSecret)).toThrow('PLATFORM_RATE_LIMIT_HMAC_SECRET');
  });

  it('rejects placeholders and reuse of JWT secrets', () => {
    expect(() => loadEnvironment({
      ...BASE,
      PLATFORM_RATE_LIMIT_HMAC_SECRET: 'CHANGE_ME_invalid',
    })).toThrow('PLATFORM_RATE_LIMIT_HMAC_SECRET');

    expect(() => loadEnvironment({
      ...BASE,
      PLATFORM_RATE_LIMIT_HMAC_SECRET: BASE.JWT_SECRET,
    })).toThrow('PLATFORM_RATE_LIMIT_HMAC_SECRET');

    expect(() => loadEnvironment({
      ...BASE,
      PLATFORM_RATE_LIMIT_HMAC_SECRET: BASE.PLATFORM_JWT_SECRET,
    })).toThrow('PLATFORM_RATE_LIMIT_HMAC_SECRET');
  });
});
