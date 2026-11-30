/**
 * Lookup lists for the upload form (Day 3, C11):
 *
 * GET /api/call-categories   - active call categories of the organization
 * GET /api/product-services  - active products/services of the organization
 *
 * Read-only and employees only (owner decision D3-8). Each router runs, in this order:
 * Cache-Control no-store -> authenticate -> requireTenantContext -> requireRoles('EMPLOYEE').
 * Two separate routers are mounted at their own paths, so unknown /api paths still answer 404.
 */
import { type RequestHandler, Router } from 'express';
import { authenticate } from '../middleware/authentication.middleware.js';
import { requireRoles } from '../middleware/authorization.middleware.js';
import { requireTenantContext } from '../middleware/tenant.middleware.js';
import { listCallCategoriesHandler, listProductServicesHandler } from '../modules/lookups/lookups.controller.js';

function createLookupRouter(handler: RequestHandler): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticate, requireTenantContext, requireRoles('EMPLOYEE'));

  router.get('/', handler);

  return router;
}

export function createCallCategoriesRouter(): Router {
  return createLookupRouter(listCallCategoriesHandler);
}

export function createProductServicesRouter(): Router {
  return createLookupRouter(listProductServicesHandler);
}
