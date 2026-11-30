/**
 * Lookup list handlers (Day 3, C11). They run after authenticate, requireTenantContext and
 * requireRoles('EMPLOYEE') (src/routes/lookups.routes.ts; owner decision D3-8: only the uploaders
 * need these lists for now).
 *
 * Answers 200 { categories } or 200 { productServices }, each a list of { id, name }, or 503
 * when the database cannot be used. The organization is never taken from the request.
 */
import type { RequestHandler } from 'express';
import { ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import { type LookupItem, listActiveCallCategories, listActiveProductServices } from './lookups.service.js';

/** GET /api/call-categories */
export const listCallCategoriesHandler: RequestHandler = async (req, res, next) => {
  let categories: LookupItem[];
  try {
    categories = await listActiveCallCategories(getTenantContext(req));
  } catch {
    next(new ServiceUnavailableError());
    return;
  }
  res.status(200).json({ categories });
};

/** GET /api/product-services */
export const listProductServicesHandler: RequestHandler = async (req, res, next) => {
  let productServices: LookupItem[];
  try {
    productServices = await listActiveProductServices(getTenantContext(req));
  } catch {
    next(new ServiceUnavailableError());
    return;
  }
  res.status(200).json({ productServices });
};
