/**
 * Dashboard API (Day 4, C15), mounted at /api/dashboard.
 *
 * GET /stats - recording statistics scoped to the caller's role (own / team / organization).
 *
 * Every request runs, in this order: Cache-Control no-store -> authenticate -> requireTenantContext
 * -> requireRoles('COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE'). The organization always comes from the
 * verified token; Row-Level Security applies to every query.
 */
import { Router } from 'express';
import { authenticate } from '../middleware/authentication.middleware.js';
import { requireRoles } from '../middleware/authorization.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import { dashboardStatsHandler } from '../modules/dashboard/dashboard.controller.js';

export function createDashboardRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticate, requireTenantContext, requireRoles('COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE'));

  router.get('/stats', dashboardStatsHandler);

  return router;
}
