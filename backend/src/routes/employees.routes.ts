/**
 * Employees API (Day 2, C7), mounted at /api/employees.
 *
 * GET   /                         - list the organization's employees
 * POST  /                         - create an employee with a login (role EMPLOYEE or MANAGER)
 * PATCH /:employeeId              - edit name, department, manager, designation, joining date
 * PATCH /:employeeId/deactivate   - deactivate the employee and their login
 *
 * Company administrators only (owner decision D2-1; approved permissions employees.read.all,
 * employees.create, employees.update and employees.assign_manager). Every request runs, in this
 * order: Cache-Control no-store -> authenticate (Bearer token plus a database re-check of the
 * account) -> requireTenantContext (rejects any organization id sent by the client) ->
 * requireRoles('COMPANY_ADMIN') (the CURRENT role from the database). There is deliberately no
 * DELETE route (owner decision Q6) and no way to change role, email, employee code or password.
 */
import { Router } from 'express';
import { authenticate } from '../middleware/authentication.middleware.js';
import { requireRoles } from '../middleware/authorization.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import {
  createEmployeeHandler,
  deactivateEmployeeHandler,
  listEmployeesHandler,
  updateEmployeeHandler,
} from '../modules/employees/employees.controller.js';

export function createEmployeesRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticate, requireTenantContext, requireRoles('COMPANY_ADMIN'));

  router.get('/', listEmployeesHandler);
  router.post('/', createEmployeeHandler);
  router.patch('/:employeeId', updateEmployeeHandler);
  router.patch('/:employeeId/deactivate', deactivateEmployeeHandler);

  return router;
}
