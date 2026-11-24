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
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate } from '../middleware/authentication.middleware.js';
import { HttpError } from '../middleware/error.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import { loginHandler, meHandler } from '../modules/auth/auth.controller.js';
import { prepareLoginService } from '../modules/auth/login.service.js';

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

  router.post('/login', loginLimiter, loginHandler);
  router.get('/me', authenticate, requireTenantContext, meHandler);

  // Create the dummy password hash now, so the first failed login is not slower than later
  // ones. A failure here is not fatal: the login path retries and answers 503 if it fails.
  void prepareLoginService().catch(() => undefined);

  return router;
}
