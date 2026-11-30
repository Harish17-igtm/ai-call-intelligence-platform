/**
 * Authentication for tenant API routes (Y4 Stage 3).
 *
 * `authenticate` runs on every protected request:
 * 1. Reads the access token ONLY from the "Authorization: Bearer <token>" header (never from
 *    cookies, the query string or the body).
 * 2. Verifies it with the tenant token service: signature, issuer, tenant audience, type,
 *    expiry and claim shape (token.service.ts).
 * 3. Re-checks the account in the database on every request (owner-approved design J-4), in a
 *    tenant transaction for the token's own organization and user: the user still exists in
 *    that organization and is active, the organization is active, the user's CURRENT role is a
 *    tenant role, and a linked employee record, if any, is active (DD-03).
 * 4. Stores the result for this request only, readable with getAuthContext(req). The role is
 *    the one read from the DATABASE; the token's role claim is never used for authorization.
 *
 * Failures:
 * - missing, malformed, invalid or expired token, or an account that is no longer allowed:
 *   401 UNAUTHORIZED with one generic body and a WWW-Authenticate header. The reason is logged
 *   server-side only, together with the request id.
 * - token configuration or database unavailable: 503 (ServiceUnavailableError).
 *
 * Never logged or returned: the token, claims other than the fixed reason code, headers, IP
 * addresses or database errors.
 *
 * Known limitation: the re-check runs in its own short transaction before the route's work,
 * so a status change made in between takes effect from the next request.
 */
import type { Request, RequestHandler, Response } from 'express';
import { logger } from '../common/logger.js';
import { getEnvironment } from '../config/environment.js';
import { withTenantTransaction } from '../database/connection.js';
import { TENANT_LOGIN_ROLE_CODES } from '../modules/auth/login.service.js';
import {
  InvalidAccessTokenError,
  TokenConfigurationError,
  verifyTenantAccessToken,
} from '../modules/auth/token.service.js';
import { HttpError, ServiceUnavailableError } from './error.middleware.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Who is making this request, established by `authenticate`. */
export interface AuthContext {
  readonly userId: string;
  readonly organizationId: string;
  /** Read from the database for THIS request (authoritative). Never the token's claim. */
  readonly roleCode: string;
  readonly tokenId: string;
  /** Token expiry in seconds since the epoch. */
  readonly tokenExpiresAt: number;
  /** TRUE while the account still uses a temporary password (read from the database for THIS request). */
  readonly mustChangePassword: boolean;
}

/** Server-side classification of an authentication failure. Never sent to a client. */
export type AuthenticationFailureReason =
  | 'token_missing'
  | 'token_malformed'
  | 'token_invalid'
  | 'token_expired'
  | 'account_not_found'
  | 'role_not_allowed'
  | 'user_not_active'
  | 'organization_not_active'
  | 'employee_not_active';

/** A route read the auth context without `authenticate` in front of it (a programming error). */
export class MissingAuthenticationError extends Error {
  constructor() {
    super('The route reads the authentication context but does not run the authenticate middleware.');
    this.name = 'MissingAuthenticationError';
  }
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const AUTHENTICATION_REQUIRED_MESSAGE = 'Authentication is required.';

/** "Bearer" (any letter case), one space, then the token: a non-empty run of token characters. */
const BEARER_PATTERN = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/i;

/**
 * Current state of the token's account. Runs under RLS in the token's organization; both
 * values are bound parameters. The explicit organization condition repeats what RLS already
 * enforces. users.user_id is the primary key and employees.user_id is UNIQUE (migration 005),
 * so at most one row can be returned.
 */
/**
 * Also reads (a) users.must_change_password (a temporary password may only be changed, nothing else) and (b) the organization's LATEST
 * subscription, to block expired ones. "Past its end date" compares the DATE end_date with today's date in UTC, the same calendar the
 * platform usage pages use; an end date of today is still valid.
 */
export const ACCOUNT_STATE_SQL =
  'SELECT u.status AS user_status, u.must_change_password, r.role_code, o.status AS organization_status, e.employment_status, ' +
  'sub.status AS subscription_status, ' +
  "(sub.end_date IS NOT NULL AND sub.end_date < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date) AS subscription_past_end " +
  'FROM public.users u ' +
  'JOIN public.roles r ON r.role_id = u.role_id ' +
  'JOIN public.organizations o ON o.organization_id = u.organization_id ' +
  'LEFT JOIN public.employees e ON e.user_id = u.user_id ' +
  'LEFT JOIN LATERAL (SELECT s.status, s.end_date FROM public.organization_subscriptions s ' +
  'WHERE s.organization_id = o.organization_id ORDER BY s.subscription_id DESC LIMIT 1) sub ON TRUE ' +
  'WHERE u.user_id = $1 AND u.organization_id = $2';

export const PASSWORD_CHANGE_REQUIRED_MESSAGE = 'You must change your temporary password before you can continue.';
export const SUBSCRIPTION_INACTIVE_MESSAGE = "Your organization's subscription is not active. Please contact your administrator.";

// ---------------------------------------------------------------------------
// Per-request storage (cannot be set or read by the client)
// ---------------------------------------------------------------------------

const contexts = new WeakMap<Request, AuthContext>();

/** Returns the authenticated identity of this request. Throws if `authenticate` did not run. */
export function getAuthContext(req: Request): AuthContext {
  const context = contexts.get(req);
  if (context === undefined) {
    throw new MissingAuthenticationError();
  }
  return context;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const requestIdOf = (res: Response): string | undefined => {
  const value = res.getHeader('X-Request-Id');
  return typeof value === 'string' ? value : undefined;
};

class AccountRejectedError extends Error {
  readonly reason: AuthenticationFailureReason;

  constructor(reason: AuthenticationFailureReason) {
    super('The account is not allowed.');
    this.name = 'AccountRejectedError';
    this.reason = reason;
  }
}

/** The organization's subscription does not allow tenant access (expired, cancelled, or past its end date). */
class SubscriptionBlockedError extends Error {
  constructor() {
    super('The subscription is not active.');
    this.name = 'SubscriptionBlockedError';
  }
}

interface AccountState {
  readonly roleCode: string;
  readonly mustChangePassword: boolean;
}

/**
 * Subscription rule: a subscription that is expired or cancelled, or a current one past its end date, blocks the organization. An
 * organization that never had a subscription is allowed unless TENANT_REQUIRE_SUBSCRIPTION=true (organizations that predate
 * subscriptions keep working). A suspended subscription is not treated differently from an active one: no rule defines it.
 */
export function subscriptionBlocksAccess(row: Readonly<Record<string, unknown>>, requireSubscription: boolean): boolean {
  const status = row['subscription_status'];
  if (status === null || status === undefined) {
    return requireSubscription;
  }
  return status === 'expired' || status === 'cancelled' || row['subscription_past_end'] === true;
}

/** Reads and evaluates the account state. Throws AccountRejectedError, SubscriptionBlockedError or ServiceUnavailableError. */
async function loadAccountRole(organizationId: string, userId: string): Promise<AccountState> {
  let rows: readonly Record<string, unknown>[];
  try {
    rows = await withTenantTransaction({ organizationId, userId }, async (client) => {
      const result = await client.query(ACCOUNT_STATE_SQL, [userId, organizationId]);
      return result.rows;
    });
  } catch {
    throw new ServiceUnavailableError();
  }
  if (rows.length > 1) {
    throw new ServiceUnavailableError();
  }
  const [row] = rows;
  if (row === undefined) {
    throw new AccountRejectedError('account_not_found');
  }
  const roleCode = row['role_code'];
  const employmentStatus = row['employment_status'];
  if (typeof roleCode !== 'string' || !TENANT_LOGIN_ROLE_CODES.has(roleCode)) {
    throw new AccountRejectedError('role_not_allowed');
  }
  if (row['user_status'] !== 'active') {
    throw new AccountRejectedError('user_not_active');
  }
  if (row['organization_status'] !== 'active') {
    throw new AccountRejectedError('organization_not_active');
  }
  if (employmentStatus === 'inactive') {
    throw new AccountRejectedError('employee_not_active');
  }
  if (employmentStatus !== null && employmentStatus !== 'active') {
    // Not a value allowed by chk_employees_status: fail closed.
    throw new ServiceUnavailableError();
  }
  if (subscriptionBlocksAccess(row, getEnvironment().tenantAccess.requireSubscription)) {
    throw new SubscriptionBlockedError();
  }
  return { roleCode, mustChangePassword: row['must_change_password'] === true };
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

function buildAuthenticate(allowPasswordChangeRequired: boolean): RequestHandler {
  return async (req, res, next) => {
  const reject = (reason: AuthenticationFailureReason, challenge: string): void => {
    const entry = { requestId: requestIdOf(res), reason };
    if (reason === 'token_missing') {
      logger.info(entry, 'Authentication required');
    } else {
      logger.warn(entry, 'Authentication rejected');
    }
    res.set('WWW-Authenticate', challenge);
    next(new HttpError(401, 'UNAUTHORIZED', AUTHENTICATION_REQUIRED_MESSAGE));
  };

  const header = req.get('authorization');
  if (header === undefined || header.trim() === '') {
    reject('token_missing', 'Bearer');
    return;
  }
  const match = BEARER_PATTERN.exec(header);
  const token = match?.[1];
  if (token === undefined) {
    reject('token_malformed', 'Bearer error="invalid_request"');
    return;
  }

  let claims: Awaited<ReturnType<typeof verifyTenantAccessToken>>;
  try {
    claims = await verifyTenantAccessToken(token);
  } catch (error: unknown) {
    if (error instanceof InvalidAccessTokenError) {
      reject(error.reason === 'expired' ? 'token_expired' : 'token_invalid', 'Bearer error="invalid_token"');
      return;
    }
    if (error instanceof TokenConfigurationError) {
      next(new ServiceUnavailableError());
      return;
    }
    next(error);
    return;
  }

  let account: AccountState;
  try {
    account = await loadAccountRole(claims.organizationId, claims.userId);
  } catch (error: unknown) {
    if (error instanceof AccountRejectedError) {
      reject(error.reason, 'Bearer error="invalid_token"');
      return;
    }
    if (error instanceof SubscriptionBlockedError) {
      logger.info({ requestId: requestIdOf(res), reason: 'subscription_not_active' }, 'Tenant access refused');
      next(new HttpError(403, 'SUBSCRIPTION_INACTIVE', SUBSCRIPTION_INACTIVE_MESSAGE));
      return;
    }
    next(error);
    return;
  }
  if (account.mustChangePassword && !allowPasswordChangeRequired) {
    next(new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', PASSWORD_CHANGE_REQUIRED_MESSAGE));
    return;
  }

  contexts.set(req, {
    userId: claims.userId,
    organizationId: claims.organizationId,
    roleCode: account.roleCode,
    tokenId: claims.tokenId,
    tokenExpiresAt: claims.expiresAt,
    mustChangePassword: account.mustChangePassword,
  });
  next();
  };
}

/** Every tenant route: refuses an account that still has a temporary password (403 PASSWORD_CHANGE_REQUIRED). */
export const authenticate: RequestHandler = buildAuthenticate(false);

/** ONLY the password-change route: the same checks, but a temporary password is allowed through so it can be changed. */
export const authenticateAllowingPasswordChange: RequestHandler = buildAuthenticate(true);
