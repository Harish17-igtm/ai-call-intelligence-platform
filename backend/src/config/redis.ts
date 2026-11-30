import { Redis, type Redis as RedisType } from 'ioredis';
import type { RedisOptions } from 'ioredis';
import { getEnvironment } from './environment.js';

let redisClient: RedisType | undefined;
let closeOperation: Promise<void> | undefined;
let connectOperation: Promise<void> | undefined;

function redisOptions(): RedisOptions {
  const redis = getEnvironment().redis;
  return {
    host: redis.host,
    port: redis.port,
    password: redis.password ?? undefined,
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeout: 2_000,
    commandTimeout: 2_000,
    maxRetriesPerRequest: 1,
    retryStrategy: (times: number) => (times <= 10 ? Math.min(times * 100, 2_000) : null),
  };
}

export function getRedisClient(): RedisType {
  if (closeOperation !== undefined) {
    throw new Error('Redis client lifecycle is closed');
  }
  redisClient ??= new Redis(redisOptions());
  return redisClient;
}

export async function ensureRedisReady(): Promise<void> {
  const client = getRedisClient();
  if (client.status === 'ready') {
    await client.ping();
    return;
  }

  if (connectOperation === undefined) {
    connectOperation = (async () => {
      if (client.status === 'wait') {
        await client.connect();
      } else if (client.status === 'connecting') {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Redis connection timeout')), 2_000);
          client.once('ready', () => {
            clearTimeout(timer);
            resolve();
          });
          client.once('error', (error: unknown) => {
            clearTimeout(timer);
            reject(error);
          });
        });
      }
      await client.ping();
    })();
  }

  try {
    await connectOperation;
  } catch (error: unknown) {
    connectOperation = undefined;
    throw error;
  }
}

export async function closeRedisClient(): Promise<void> {
  closeOperation ??= (async () => {
    if (redisClient === undefined) return;
    const client = redisClient;
    redisClient = undefined;
    connectOperation = undefined;
    if (client.status !== 'end' && client.status !== 'close') {
      await client.quit();
    }
  })();
  return closeOperation;
}