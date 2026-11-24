/**
 * Role-based authorization for tenant API routes (Y4 Stage 3; owner-approved design J-4).
 *
 * requireRoles(...roles) lets a request through only when the user's CURRENT role, read from
 * the database by `authenticate` for this very request, is one of `roles`. The token's role
 * claim is never used. Otherwise: 403 FORBIDDEN with a fixed message; the denial is logged with
 * the request id and a fixed reason code only.
 *
 * Rules inside an organization (an employee sees only their own recordings, a manager only
 * their team, and so on) depend on the data and belong to the individual routes.
 *
 * Must run after `authenticate`; otherwise MissingAuthenticationError (a programming error,
 * answered with a generic 500) is raised.
 */
import type { RequestHandler, Response } from 'express';
import { logger } from '../common/logger.js';
import { TENANT_LOGIN_ROLE_CODES } from '../modules/auth/login.service.js';
import { type AuthContext, getAuthContext } from './authentication.middleware.js';
import { HttpError } from './error.middleware.js';

/** The tenant role codes (database/seeds/README.md). SUPER_ADMIN is never a tenant role. */
export type TenantRoleCode = 'COMPANY_ADMIN' | 'MANAGER' | 'EMPLOYEE';

export const FORBIDDEN_MESSAGE = 'You do not have permission to perform this action.';

const requestIdOf = (res: Response): string | undefined => {
  const value = res.getHeader('X-Request-Id');
  return typeof value === 'string' ? value : undefined;
};

/**
 * Allows only the given tenant roles. Throws TypeError when created without roles or with a
 * code that is not a tenant role, so a misconfigured route fails at startup, not at runtime.
 */
export function requireRoles(...roles: readonly TenantRoleCode[]): RequestHandler {
  if (roles.length === 0 || roles.some((role) => !TENANT_LOGIN_ROLE_CODES.has(role))) {
    throw new TypeError('requireRoles() needs one or more tenant role codes.');
  }
  const allowed: ReadonlySet<string> = new Set(roles);

  return (req, res, next) => {
    let context: AuthContext;
    try {
      context = getAuthContext(req);
    } catch (error: unknown) {
      next(error);
      return;
    }
    if (!allowed.has(context.roleCode)) {
      logger.warn({ requestId: requestIdOf(res), reason: 'role_not_permitted' }, 'Authorization denied');
      next(new HttpError(403, 'FORBIDDEN', FORBIDDEN_MESSAGE));
      return;
    }
    next();
  };
}
