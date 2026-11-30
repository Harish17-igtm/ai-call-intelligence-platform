/**
 * Authentication routes (Y4 Stage 2), mounted at /api/auth.
 *
 * POST /login
 * - Rate limit (owner-approved): 10 requests per client IP per minute, counting every attempt
 *   (successful or not). The 11th request in the window gets HTTP 429 in the standard error
 *   shape. Standard RateLimit / RateLimit-Policy headers (draft-8) and Retry-After are sent.
 * - Every response from these routes carries Cache-Control: no-store (tokens must not be cached).
 *
 * GET /me (Y4 Stage 3): authenticate -> requireTenantContext -> the signed-in user's identity,
 * current database role and display names.
 *
 * Limitations:
 * - The counter lives in this process's memory (one counter per running API process, reset on
 *   restart). Several API instances would need a shared store such as Redis.
 * - The client IP is the TCP peer address: Express "trust proxy" is not enabled. Behind a
 *   reverse proxy every client would share the proxy's address until that is configured.
 */
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate, authenticateAllowingPasswordChange } from '../middleware/authentication.middleware.js';
import { HttpError } from '../middleware/error.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import { changePasswordHandler, loginHandler, meHandler } from '../modules/auth/auth.controller.js';
import { prepareLoginService } from '../modules/auth/login.service.js';
import { createPlatformIpRateLimitMiddleware } from '../modules/platform-auth/platform-rate-limiter.js';

export const LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;
export const LOGIN_RATE_LIMIT_MAX = 10;
export const TOO_MANY_LOGIN_ATTEMPTS_MESSAGE = 'Too many login attempts. Please try again later.';

/** Creates the router with its own rate-limit counter (one per application instance). */
export function createAuthRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const loginLimiter = rateLimit({
    windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
    limit: LOGIN_RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(new HttpError(429, 'TOO_MANY_REQUESTS', TOO_MANY_LOGIN_ATTEMPTS_MESSAGE));
    },
  });

  const platformLoginLimiter = createPlatformIpRateLimitMiddleware();
  const unifiedLoginLimiter: RequestHandler = (req, res, next) => {
    const body = req.body as unknown;
    const isPlatformLogin =
      typeof body === 'object' &&
      body !== null &&
      ('organizationCode' in body
        ? (body.organizationCode === undefined || body.organizationCode === null || body.organizationCode === '')
        : true);
    if (isPlatformLogin) {
      platformLoginLimiter(req, res, next);
      return;
    }
    loginLimiter(req, res, next);
  };

  router.post('/login', unifiedLoginLimiter, loginHandler);
  router.get('/me', authenticate, requireTenantContext, meHandler);

  // Password change: its own limiter (the current password is checked, so repeated guesses must be slowed down), and the one tenant route
  // that accepts an account still holding a temporary password.
  const passwordChangeLimiter = rateLimit({
    windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
    limit: LOGIN_RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(new HttpError(429, 'TOO_MANY_REQUESTS', TOO_MANY_LOGIN_ATTEMPTS_MESSAGE));
    },
  });
  router.post('/change-password', passwordChangeLimiter, authenticateAllowingPasswordChange, requireTenantContext, changePasswordHandler);

  // Create the dummy password hash now, so the first failed login is not slower than later
  // ones. A failure here is not fatal: the login path retries and answers 503 if it fails.
  void prepareLoginService().catch(() => undefined);

  return router;
}
