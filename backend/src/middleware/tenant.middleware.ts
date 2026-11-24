/**
 * Tenant context for tenant API routes (Y4 Stage 3; DD-08a: tenant context only from a
 * verified token).
 *
 * - getTenantContext(req) returns { organizationId, userId } for withTenantTransaction. The
 *   values come ONLY from the authenticated request (getAuthContext): the verified token,
 *   re-checked against the database by `authenticate`. Never from the body, query or headers.
 * - requireTenantContext refuses requests that try to name an organization themselves, so a
 *   mistake in a route can never pick up a client-chosen tenant: a top-level `organizationId`
 *   or `organization_id` field in the query string or JSON body, or an X-Organization-Id
 *   header, is answered with 400 BAD_REQUEST before the route runs.
 *
 * Both must run after `authenticate`; otherwise MissingAuthenticationError (a programming
 * error, answered with a generic 500) is raised.
 */
import type { Request, RequestHandler } from 'express';
import type { AuthenticatedTenantContext } from '../database/connection.js';
import { getAuthContext } from './authentication.middleware.js';
import { HttpError } from './error.middleware.js';

export const CLIENT_TENANT_MESSAGE = 'The request must not specify an organization.';

/** Field names a client might use to choose a tenant. */
const CLIENT_TENANT_KEYS: readonly string[] = ['organizationId', 'organization_id'];
const CLIENT_TENANT_HEADER = 'x-organization-id';

const namesTenant = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  CLIENT_TENANT_KEYS.some((key) => Object.hasOwn(value, key));

/** The tenant context for withTenantTransaction, taken only from the authenticated request. */
export function getTenantContext(req: Request): AuthenticatedTenantContext {
  const { organizationId, userId } = getAuthContext(req);
  return { organizationId, userId };
}

export const requireTenantContext: RequestHandler = (req, _res, next) => {
  try {
    getAuthContext(req);
  } catch (error: unknown) {
    next(error);
    return;
  }
  if (req.get(CLIENT_TENANT_HEADER) !== undefined || namesTenant(req.query) || namesTenant(req.body)) {
    next(new HttpError(400, 'BAD_REQUEST', CLIENT_TENANT_MESSAGE));
    return;
  }
  next();
};
