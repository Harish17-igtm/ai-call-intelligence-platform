/**
 * HTTP handlers for tenant authentication: POST /api/auth/login (Y4 Stage 2) and
 * GET /api/auth/me (Y4 Stage 3, documented at meHandler below).
 *
 * Login:
 * Maps the login service's outcomes to HTTP:
 * - success                  -> 200 with { accessToken, tokenType, expiresAt, user }
 * - LoginInputError          -> 400 BAD_REQUEST (the invalid field is NOT named in the response)
 * - InvalidCredentialsError  -> 401 INVALID_CREDENTIALS, one identical body for every reason
 * - LoginUnavailableError    -> 503 SERVICE_UNAVAILABLE (via the central error handler)
 * - anything else            -> passed on unchanged; the central error handler answers 500
 *
 * Logging: a rejected login writes ONE entry containing only the server-generated request id
 * and the fixed reason code. Never the organization code, login identifier, password, token,
 * IP address, headers or body. The request logger in app.ts records method, path and status.
 */
import type { RequestHandler, Response } from 'express';
import { logger } from '../../common/logger.js';
import { withTenantTransaction } from '../../database/connection.js';
import { AUTHENTICATION_REQUIRED_MESSAGE, getAuthContext } from '../../middleware/authentication.middleware.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import { InvalidCredentialsError, LoginInputError, LoginUnavailableError, login } from './login.service.js';

export const INVALID_REQUEST_MESSAGE = 'The login request is not valid.';
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid organization code, login ID or password.';

const requestIdOf = (res: Response): string | undefined => {
  const value = res.getHeader('X-Request-Id');
  return typeof value === 'string' ? value : undefined;
};

export const loginHandler: RequestHandler = async (req, res, next) => {
  try {
    // req.body is the parsed JSON object, or undefined for any other content type; the
    // service validates it (exact fields, organization code required) before anything else.
    const result = await login(req.body as unknown);
    res.status(200).json(result);
  } catch (error: unknown) {
    if (error instanceof LoginInputError) {
      next(new HttpError(400, 'BAD_REQUEST', INVALID_REQUEST_MESSAGE));
      return;
    }
    if (error instanceof InvalidCredentialsError) {
      logger.warn({ requestId: requestIdOf(res), reason: error.reason }, 'Login rejected');
      next(new HttpError(401, 'INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE));
      return;
    }
    if (error instanceof LoginUnavailableError) {
      next(new ServiceUnavailableError());
      return;
    }
    next(error);
  }
};

/** Display fields of the signed-in user. Runs under RLS in the user's own organization. */
const PROFILE_SQL =
  'SELECT u.full_name, o.company_name ' +
  'FROM public.users u JOIN public.organizations o ON o.organization_id = u.organization_id ' +
  'WHERE u.user_id = $1';

/**
 * GET /api/auth/me (Y4 Stage 3). Runs after authenticate and requireTenantContext.
 * Returns the signed-in user's identity, CURRENT role (from the database) and display names.
 * No e-mail, phone, password hash or token is returned.
 */
export const meHandler: RequestHandler = async (req, res, next) => {
  try {
    const auth = getAuthContext(req);
    let rows: readonly Record<string, unknown>[];
    try {
      rows = await withTenantTransaction(getTenantContext(req), async (client) => {
        const result = await client.query(PROFILE_SQL, [auth.userId]);
        return result.rows;
      });
    } catch {
      next(new ServiceUnavailableError());
      return;
    }
    const [row] = rows;
    if (row === undefined) {
      // The account disappeared after authenticate checked it: treat as signed out.
      res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
      next(new HttpError(401, 'UNAUTHORIZED', AUTHENTICATION_REQUIRED_MESSAGE));
      return;
    }
    const fullName = row['full_name'];
    const organizationName = row['company_name'];
    if (rows.length > 1 || typeof fullName !== 'string' || typeof organizationName !== 'string') {
      next(new ServiceUnavailableError());
      return;
    }
    res.status(200).json({
      user: {
        userId: auth.userId,
        organizationId: auth.organizationId,
        roleCode: auth.roleCode,
        fullName,
        organizationName,
      },
      tokenExpiresAt: auth.tokenExpiresAt,
    });
  } catch (error: unknown) {
    next(error);
  }
};
