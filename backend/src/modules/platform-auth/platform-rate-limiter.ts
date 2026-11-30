import { createHmac } from 'node:crypto';
import type { RequestHandler, Request, Response } from 'express';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import type { Redis as RedisType } from 'ioredis';
import { getEnvironment } from '../../config/environment.js';
import { ensureRedisReady, getRedisClient } from '../../config/redis.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';

export const PLATFORM_IP_LIMIT = 10;
export const PLATFORM_IP_WINDOW_MS = 15 * 60 * 1000;
export const PLATFORM_FAILED_IDENTIFIER_LIMIT = 5;
export const PLATFORM_FAILED_IDENTIFIER_WINDOW_MS = 15 * 60 * 1000;
export const PLATFORM_RATE_LIMIT_NAMESPACE = 'aicall:platform-auth';

export const IP_STORE_PREFIX = `${PLATFORM_RATE_LIMIT_NAMESPACE}:ip:`;
export const FAILED_IDENTIFIER_STORE_PREFIX = `${PLATFORM_RATE_LIMIT_NAMESPACE}:failed-id:`;

export class PlatformRateLimitUnavailableError extends Error {
  constructor() {
    super('Platform rate limiting is temporarily unavailable.');
    this.name = 'PlatformRateLimitUnavailableError';
  }
}

interface RateLimitRecord {
  readonly totalHits: number;
  readonly resetTime: Date;
}

export interface PlatformRateStore {
  increment(key: string): Promise<RateLimitRecord>;
  get(key: string): Promise<RateLimitRecord | undefined>;
}

function hmacDigest(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function normalizePlatformLoginIdentifier(value: string): string {
  return value.trim().normalize('NFKC').toLowerCase();
}

export function platformIdentifierKey(identifier: string, secret: string): string {
  return hmacDigest(secret, normalizePlatformLoginIdentifier(identifier));
}

export function platformIpKey(ip: string, secret: string): string {
  const normalized =
    ip === '::ffff:127.0.0.1' ? '127.0.0.1' :
    ip.startsWith('::ffff:') ? ip.slice(7) :
    ip;
  return hmacDigest(secret, normalized);
}

export function getPlatformRateLimitHmacSecret(): string {
  const secret = getEnvironment().auth.platformRateLimitHmacSecret;
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new PlatformRateLimitUnavailableError();
  }
  return secret;
}

export function createRedisSendCommand(client: RedisType) {
  return async (command: string, ...args: string[]): Promise<RedisReply> =>
    client.call(command, ...args) as Promise<RedisReply>;
}

export function createPlatformRateStore(prefix: string, client: RedisType): PlatformRateStore {
  return new RedisStore({
    prefix,
    sendCommand: createRedisSendCommand(client),
  }) as PlatformRateStore;
}

let ipStore: PlatformRateStore | undefined;
let failedIdentifierStore: PlatformRateStore | undefined;
let ipStoreInitialization: Promise<void> | undefined;
let failedIdentifierStoreInitialization: Promise<void> | undefined;

async function stores(client: RedisType): Promise<{ ip: PlatformRateStore; identifier: PlatformRateStore }> {
  ipStore ??= createPlatformRateStore(IP_STORE_PREFIX, client);
  failedIdentifierStore ??= createPlatformRateStore(FAILED_IDENTIFIER_STORE_PREFIX, client);
  ipStoreInitialization ??= (ipStore as RedisStore).init({ windowMs: PLATFORM_IP_WINDOW_MS } as never);
  failedIdentifierStoreInitialization ??= (failedIdentifierStore as RedisStore).init({
    windowMs: PLATFORM_FAILED_IDENTIFIER_WINDOW_MS,
  } as never);
  await Promise.all([ipStoreInitialization, failedIdentifierStoreInitialization]);
  return { ip: ipStore, identifier: failedIdentifierStore };
}

async function withRedisStore<T>(
  operation: (stores: { ip: PlatformRateStore; identifier: PlatformRateStore }) => Promise<T>,
): Promise<T> {
  try {
    await ensureRedisReady();
    return await operation(await stores(getRedisClient()));
  } catch {
    throw new PlatformRateLimitUnavailableError();
  }
}

export type PlatformIpLimitResult =
  | { readonly allowed: true; readonly remaining: number; readonly resetTime: Date }
  | { readonly allowed: false; readonly resetTime: Date };

export async function checkPlatformIpLimit(ip: string): Promise<PlatformIpLimitResult> {
  const secret = getPlatformRateLimitHmacSecret();
  return withRedisStore(async ({ ip: store }) => {
    const record = await store.increment(platformIpKey(ip, secret));
    if (record.totalHits <= PLATFORM_IP_LIMIT) {
      return {
        allowed: true,
        remaining: Math.max(0, PLATFORM_IP_LIMIT - record.totalHits),
        resetTime: record.resetTime,
      };
    }
    return { allowed: false, resetTime: record.resetTime };
  });
}

export type PlatformIdentifierLimitResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly resetTime: Date };

export async function checkPlatformFailedIdentifierLimit(identifier: string): Promise<PlatformIdentifierLimitResult> {
  const secret = getPlatformRateLimitHmacSecret();
  return withRedisStore(async ({ identifier: store }) => {
    const record = await store.get(platformIdentifierKey(identifier, secret));
    if (record === undefined) return { allowed: true };
    if (Number.isNaN(record.totalHits)) {
      // For a key that does not exist, Redis answers nil inside the Lua reply and rate-limit-redis parses it as NaN (observed against a real
      // Redis 7.4 in the end-to-end rehearsal). NaN is NOT "over the limit": with an expired or missing reset time the key does not exist, so no
      // failures were recorded. A NaN with a LIVE reset time is an unreadable counter and stays blocked (fail closed).
      return record.resetTime.getTime() <= Date.now() ? { allowed: true } : { allowed: false, resetTime: record.resetTime };
    }
    if (record.totalHits < PLATFORM_FAILED_IDENTIFIER_LIMIT) return { allowed: true };
    return { allowed: false, resetTime: record.resetTime };
  });
}

export async function recordPlatformFailedLogin(identifier: string): Promise<void> {
  const secret = getPlatformRateLimitHmacSecret();
  await withRedisStore(async ({ identifier: store }) => {
    await store.increment(platformIdentifierKey(identifier, secret));
  });
}

function peerIp(req: Request): string {
  return req.socket.remoteAddress ?? 'unknown';
}

function setLimitHeaders(res: Response, limit: number, remaining: number, resetTime: Date): void {
  const resetSeconds = Math.max(0, Math.ceil((resetTime.getTime() - Date.now()) / 1000));
  res.setHeader('RateLimit-Limit', String(limit));
  res.setHeader('RateLimit-Remaining', String(Math.max(0, remaining)));
  res.setHeader('RateLimit-Reset', String(resetSeconds));
  res.setHeader('RateLimit-Policy', `${limit};w=${resetSeconds}`);
  res.setHeader('Retry-After', String(resetSeconds));
}

export function createPlatformIpRateLimitMiddleware(
  checkLimit: (ip: string) => Promise<PlatformIpLimitResult> = checkPlatformIpLimit,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const result = await checkLimit(peerIp(req));
      if (!result.allowed) {
        const remaining = 0;
        setLimitHeaders(res, PLATFORM_IP_LIMIT, remaining, result.resetTime);
        next(new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many login attempts. Please try again later.'));
        return;
      }
      setLimitHeaders(res, PLATFORM_IP_LIMIT, result.remaining, result.resetTime);
      next();
    } catch (error: unknown) {
      if (error instanceof PlatformRateLimitUnavailableError) {
        next(new ServiceUnavailableError());
        return;
      }
      next(error);
    }
  };
}
