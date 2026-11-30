import type { RequestHandler } from 'express';
import { createPlatformIpRateLimitMiddleware } from './platform-rate-limiter.js';
import {
  authenticatePlatformAccount,
  InvalidPlatformCredentialsError,
  PlatformAuthenticationUnavailableError,
  PlatformRateLimitExceededError,
} from './platform-auth.service.js';
import { verifyPlatformAccessToken } from './platform-token.service.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getPlatformAuthContext } from '../../middleware/platform-authentication.middleware.js';

export const platformIpRateLimit = createPlatformIpRateLimitMiddleware();

export const platformLoginHandler: RequestHandler = async (req, res, next) => {
  try {
    const body = req.body as unknown;
    if (typeof body !== 'object' || body === null) {
      next(new HttpError(400, 'BAD_REQUEST', 'The login request is not valid.'));
      return;
    }
    const fields = body as Record<string, unknown>;
    if (!Object.keys(fields).every((key) => key === 'loginIdentifier' || key === 'password')) {
      next(new HttpError(400, 'BAD_REQUEST', 'The login request is not valid.'));
      return;
    }
    const result = await authenticatePlatformAccount({
      loginIdentifier: typeof fields.loginIdentifier === 'string' ? fields.loginIdentifier : '',
      password: typeof fields.password === 'string' ? fields.password : '',
    });
    const claims = await verifyPlatformAccessToken(result.accessToken);
    res.status(200).json({
      accessToken: result.accessToken,
      tokenType: 'Bearer',
      expiresAt: result.expiresAt,
      user: { userId: claims.userId, organizationId: null, roleCode: 'SUPER_ADMIN' },
    });
  } catch (error: unknown) {
    if (error instanceof InvalidPlatformCredentialsError) {
      next(new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid platform credentials.'));
      return;
    }
    if (error instanceof PlatformRateLimitExceededError) {
      next(new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many login attempts. Please try again later.'));
      return;
    }
    if (error instanceof PlatformAuthenticationUnavailableError) {
      next(new ServiceUnavailableError());
      return;
    }
    next(error);
  }
};

export const platformMeHandler: RequestHandler = async (req, res, next) => {
  try {
    const auth = getPlatformAuthContext(req);
    res.status(200).json({
      user: {
        userId: auth.userId,
        organizationId: null,
        roleCode: auth.roleCode,
        fullName: auth.fullName,
        email: auth.email,
      },
      tokenExpiresAt: auth.tokenExpiresAt,
    });
  } catch {
    next(new HttpError(401, 'UNAUTHORIZED', 'Platform authentication is required.'));
  }
};
