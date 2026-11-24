/**
 * Departments API (Day 2, C6), mounted at /api/departments.
 *
 * GET  /  - list the organization's departments
 * POST /  - create a department
 *
 * Company administrators only (owner decision D2-1; approved permission departments.manage).
 * Every request runs, in this order: Cache-Control no-store -> authenticate (Bearer token plus a
 * database re-check of the account) -> requireTenantContext (rejects any organization id sent
 * by the client) -> requireRoles('COMPANY_ADMIN') (the CURRENT role from the database).
 * The organization always comes from the verified token; Row-Level Security applies to every
 * query. There is deliberately no update or delete route (Day 2 scope).
 */
import { Router } from 'express';
import { authenticate } from '../middleware/authentication.middleware.js';
import { requireRoles } from '../middleware/authorization.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import { createDepartmentHandler, listDepartmentsHandler } from '../modules/departments/departments.controller.js';

export function createDepartmentsRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticate, requireTenantContext, requireRoles('COMPANY_ADMIN'));

  router.get('/', listDepartmentsHandler);
  router.post('/', createDepartmentHandler);

  return router;
}
