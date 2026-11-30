/**
 * Super Admin (platform) API, mounted at /api/platform. Every route: Cache-Control no-store -> authenticatePlatform (a PLATFORM
 * token, verified with the platform secret, issuer and audience, plus a database re-check that the account is an active
 * SUPER_ADMIN) -> handler. A tenant token is never accepted here, and a platform token is never accepted by the tenant routes.
 * Endpoint-by-endpoint database privileges: docs/SECURITY/platform-endpoint-permission-matrix.md.
 *
 * Organization creation (with its first Company Admin) and subscription assignment / changes go through restricted database functions
 * (migration 020), never through broad table grants. Not provided on purpose: item-level recording or employee access.
 */
import { Router } from 'express';
import { authenticatePlatform } from '../middleware/platform-authentication.middleware.js';
import {
  assignSubscriptionHandler, createOrganizationHandler, updateSubscriptionHandler,
  changeCompanyAdminStatusHandler, changeOrganizationStatusHandler, createPlanHandler, getOrganizationHandler, listAiLimitsHandler,
  listAuditLogsHandler, listCompanyAdminsHandler, listOrganizationsHandler, listPlansHandler, overviewHandler, settingsHandler,
  updateLimitsHandler, updatePlanHandler, usageHandler,
} from '../modules/platform/platform.controller.js';

export function createPlatformRouter(): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(authenticatePlatform);

  router.get('/overview', overviewHandler);
  router.get('/organizations', listOrganizationsHandler);
  router.post('/organizations', createOrganizationHandler);
  router.get('/organizations/:organizationId', getOrganizationHandler);
  router.patch('/organizations/:organizationId/status', changeOrganizationStatusHandler);
  router.put('/organizations/:organizationId/subscription/limits', updateLimitsHandler);
  router.post('/organizations/:organizationId/subscription', assignSubscriptionHandler);
  router.patch('/organizations/:organizationId/subscription', updateSubscriptionHandler);
  router.get('/company-admins', listCompanyAdminsHandler);
  router.patch('/company-admins/:userId/status', changeCompanyAdminStatusHandler);
  router.get('/subscription-plans', listPlansHandler);
  router.post('/subscription-plans', createPlanHandler);
  router.patch('/subscription-plans/:planId', updatePlanHandler);
  router.get('/ai-limits', listAiLimitsHandler);
  router.get('/usage', usageHandler);
  router.get('/audit-logs', listAuditLogsHandler);
  router.get('/settings', settingsHandler);
  return router;
}
