/**
 * Dashboard handler (Day 4, C15). It runs after authenticate, requireTenantContext and
 * requireRoles('COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE') (src/routes/dashboard.routes.ts).
 *
 * GET /api/dashboard/stats answers 200 { stats }, 400 when ANY query parameter is sent (the
 * endpoint takes none), or 503 when the database cannot be used. The scope comes from the caller's
 * current role in the database, never from the request.
 */
import type { RequestHandler } from 'express';
import { logger } from '../../common/logger.js';
import { getAuthContext } from '../../middleware/authentication.middleware.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import { INVALID_QUERY_MESSAGE } from '../recordings/recordings-history.controller.js';
import { hasNoQueryParameters } from '../recordings/recordings-query.validation.js';
import { getDashboardStats } from './dashboard.service.js';

const SAFE_NAME = /^[A-Za-z0-9_]{1,64}$/;

/** GET /api/dashboard/stats */
export const dashboardStatsHandler: RequestHandler = async (req, res, next) => {
  if (!hasNoQueryParameters(req.query)) {
    next(new HttpError(400, 'BAD_REQUEST', INVALID_QUERY_MESSAGE));
    return;
  }
  const { roleCode } = getAuthContext(req);
  if (roleCode !== 'COMPANY_ADMIN' && roleCode !== 'MANAGER' && roleCode !== 'EMPLOYEE') {
    next(new ServiceUnavailableError());
    return;
  }
  try {
    const stats = await getDashboardStats(getTenantContext(req), roleCode);
    res.status(200).json({ stats });
  } catch (error: unknown) {
    const requestId = res.getHeader('X-Request-Id');
    const errorType = error instanceof Error && SAFE_NAME.test(error.name) ? error.name : typeof error;
    logger.warn({ requestId: typeof requestId === 'string' ? requestId : undefined, errorType }, 'Dashboard statistics failed');
    next(new ServiceUnavailableError());
  }
};
