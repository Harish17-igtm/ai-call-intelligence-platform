import type { RequestHandler, Response } from 'express';
import { logger } from '../common/logger.js';
import { platformActorFromVerifiedUserId, withPlatformTransaction, type PlatformActorId } from '../database/connection.js';
import {
  InvalidPlatformTokenError,
  PlatformTokenConfigurationError,
  verifyPlatformAccessToken,
} from '../modules/platform-auth/platform-token.service.js';
import { HttpError, ServiceUnavailableError } from './error.middleware.js';

export const PLATFORM_AUTHENTICATION_REQUIRED_MESSAGE = 'Platform authentication is required.';

export interface PlatformAuthContext {
  readonly userId: string;
  readonly roleCode: 'SUPER_ADMIN';
  readonly tokenId: string;
  readonly tokenExpiresAt: number;
  readonly fullName: string;
  readonly email: string;
}

const contexts = new WeakMap<object, PlatformAuthContext>();

const requestIdOf = (res: Response): string | undefined =>
  typeof res.getHeader('X-Request-Id') === 'string' ? String(res.getHeader('X-Request-Id')) : undefined;

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i;

export function getPlatformAuthContext(req: object): PlatformAuthContext {
  const context = contexts.get(req);
  if (context === undefined) throw new Error('Missing platform authentication');
  return context;
}

/**
 * The verified platform actor of a request that passed authenticatePlatform. This is the ONLY producer of a PlatformActorId
 * (design D10): request bodies, query strings and headers can never name the actor of a platform operation.
 * Throws when the request was not authenticated, so a route that forgot the middleware fails closed.
 */
export function getVerifiedPlatformActor(req: object): PlatformActorId {
  return platformActorFromVerifiedUserId(getPlatformAuthContext(req).userId);
}

export const authenticatePlatform: RequestHandler = async (req, res, next) => {
  const reject = (reason: 'token_missing' | 'token_malformed' | 'token_invalid'): void => {
    logger.warn({ requestId: requestIdOf(res), reason }, 'Platform authentication rejected');
    res.set('WWW-Authenticate', 'Bearer');
    next(new HttpError(401, 'UNAUTHORIZED', PLATFORM_AUTHENTICATION_REQUIRED_MESSAGE));
  };

  const header = req.get('authorization');
  if (header === undefined || header.trim() === '') {
    reject('token_missing');
    return;
  }
  const token = BEARER_PATTERN.exec(header)?.[1];
  if (token === undefined) {
    reject('token_malformed');
    return;
  }

  let claims: Awaited<ReturnType<typeof verifyPlatformAccessToken>>;
  try {
    claims = await verifyPlatformAccessToken(token);
  } catch (error: unknown) {
    if (error instanceof InvalidPlatformTokenError) {
      reject('token_invalid');
      return;
    }
    if (error instanceof PlatformTokenConfigurationError) {
      next(new ServiceUnavailableError());
      return;
    }
    next(error);
    return;
  }

  try {
    const rows = await withPlatformTransaction(async (client) => {
      const result = await client.query(
        'SELECT u.full_name, u.status, r.role_code, u.organization_id, u.email ' +
        'FROM public.users u JOIN public.roles r ON r.role_id = u.role_id ' +
        'WHERE u.user_id = $1',
        [claims.userId],
      );
      return result.rows;
    });
    const [row] = rows;
    if (
      rows.length !== 1 ||
      row === undefined ||
      row['organization_id'] !== null ||
      row['role_code'] !== 'SUPER_ADMIN' ||
      row['status'] !== 'active'
    ) {
      reject('token_invalid');
      return;
    }
    if (typeof row['full_name'] !== 'string' || typeof row['email'] !== 'string') {
      next(new ServiceUnavailableError());
      return;
    }
    contexts.set(req, {
      userId: claims.userId,
      roleCode: 'SUPER_ADMIN',
      tokenId: claims.tokenId,
      tokenExpiresAt: claims.expiresAt,
      fullName: row['full_name'],
      email: row['email'],
    });
    next();
  } catch {
    next(new ServiceUnavailableError());
  }
};
