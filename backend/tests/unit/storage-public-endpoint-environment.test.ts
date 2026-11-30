/**
 * S3_PUBLIC_ENDPOINT (optional): the browser-reachable storage address used only to sign playback links, for an API that reaches the
 * storage by another address (for example a Docker container name). Fabricated values only; no network, database or .env access.
 */
import { describe, expect, it } from 'vitest';
import { loadEnvironment } from '../../src/config/environment.js';

const BASE = {
  NODE_ENV: 'development',
  CORS_ORIGIN: 'http://localhost:3000',
  JWT_SECRET: 'FAKE-tenant-jwt-secret-at-least-32-bytes',
  PLATFORM_JWT_SECRET: 'FAKE-platform-jwt-secret-at-least-32-bytes',
  PLATFORM_RATE_LIMIT_HMAC_SECRET: 'FAKE-platform-rate-limit-hmac-secret-at-least-32-bytes',
  DB_NAME: 'fake_db',
  DB_APP_USER: 'fake_app',
  DB_APP_PASSWORD: 'FAKE-db-password',
  S3_BUCKET: 'fake-bucket',
  S3_ENDPOINT: 'http://fake-rustfs:9000',
  S3_ACCESS_KEY: 'FAKE-ACCESS',
  S3_SECRET_KEY: 'FAKE-SECRET-KEY',
  REDIS_PASSWORD: '',
};

describe('S3_PUBLIC_ENDPOINT environment validation', () => {
  it('is null when not set (the normal endpoint is used)', () => {
    expect(loadEnvironment(BASE).storage.publicEndpoint).toBeNull();
  });

  it('is read when set and leaves the internal endpoint unchanged', () => {
    const storage = loadEnvironment({ ...BASE, S3_PUBLIC_ENDPOINT: 'http://127.0.0.1:9100' }).storage;
    expect(storage.publicEndpoint).toBe('http://127.0.0.1:9100');
    expect(storage.endpoint).toBe('http://fake-rustfs:9000');
  });

  it('treats a blank value as not set', () => {
    expect(loadEnvironment({ ...BASE, S3_PUBLIC_ENDPOINT: '' }).storage.publicEndpoint).toBeNull();
  });

  it('rejects a value that is not an http(s) address', () => {
    expect(() => loadEnvironment({ ...BASE, S3_PUBLIC_ENDPOINT: 'not-a-url' })).toThrow('S3_PUBLIC_ENDPOINT');
  });

  it('is refused without S3_ENDPOINT (it would be meaningless)', () => {
    const { S3_ENDPOINT: _omit, S3_ACCESS_KEY: _a, S3_SECRET_KEY: _s, ...noEndpoint } = BASE;
    expect(() => loadEnvironment({ ...noEndpoint, S3_PUBLIC_ENDPOINT: 'http://127.0.0.1:9100' })).toThrow('S3_PUBLIC_ENDPOINT');
  });

  it('must use https in production, like S3_ENDPOINT', () => {
    const production = { ...BASE, NODE_ENV: 'production', CORS_ORIGIN: 'https://app.example.test', DB_SSL: 'true', S3_ENDPOINT: 'https://fake-rustfs:9000' };
    expect(() => loadEnvironment({ ...production, S3_PUBLIC_ENDPOINT: 'http://storage.example.test' })).toThrow('S3_PUBLIC_ENDPOINT');
    expect(loadEnvironment({ ...production, S3_PUBLIC_ENDPOINT: 'https://storage.example.test' }).storage.publicEndpoint).toBe('https://storage.example.test');
  });
});
