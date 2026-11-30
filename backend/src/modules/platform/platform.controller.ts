/**
 * Platform (Super Admin) HTTP handlers. Every handler: validates input strictly (platform.validation.ts), takes the actor ONLY
 * from the authenticated request (getVerifiedPlatformActor: request data can never name the actor), and calls the platform
 * repository, which runs in one verified transaction. No handler touches the database directly.
 */
import { isIP } from 'node:net';
import type { Request, RequestHandler } from 'express';
import { PlatformActorRejectedError, PlatformDatabaseNotConfiguredError, PlatformIdentityRejectedError } from '../../database/connection.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getVerifiedPlatformActor } from '../../middleware/platform-authentication.middleware.js';
import { hashPassword } from '../auth/password.service.js';
import * as repository from './platform.repository.js';
import {
  assignSubscriptionBody, createOrganizationBody, createPlanBody, isOrganizationId, isPlanId, isPositiveBigintId, listAuditLogsQuery, listCompanyAdminsQuery, listOrganizationsQuery,
  organizationStatusBody, paginationOnlyQuery, parseOrThrow, updateLimitsBody, updatePlanBody, updateSubscriptionBody, usageQuery, userStatusBody,
} from './platform.validation.js';

const auditMeta = (req: Request): repository.AuditMeta => {
  const ip = typeof req.ip === 'string' && isIP(req.ip) !== 0 ? req.ip : null;
  const agent = req.get('user-agent');
  return { ipAddress: ip, userAgent: typeof agent === 'string' && agent.length > 0 ? agent : null };
};

const badId = (): HttpError => new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid.');

/** Maps database-layer failures to safe responses; everything else goes to the shared error handler unchanged. */
function mapError(error: unknown): unknown {
  if (error instanceof PlatformActorRejectedError) return new HttpError(401, 'UNAUTHORIZED', 'Platform authentication is required.');
  if (error instanceof PlatformIdentityRejectedError || error instanceof PlatformDatabaseNotConfiguredError) return new ServiceUnavailableError();
  return error;
}

function handler(run: (req: Request) => Promise<{ status?: number; body: unknown }>): RequestHandler {
  return async (req, res, next) => {
    try {
      const result = await run(req);
      res.status(result.status ?? 200).json(result.body);
    } catch (error: unknown) {
      next(mapError(error));
    }
  };
}
const actorOf = (req: Request) => getVerifiedPlatformActor(req);

export const overviewHandler = handler(async (req) => ({ body: await repository.getOverview(actorOf(req)) }));

export const listOrganizationsHandler = handler(async (req) =>
  ({ body: await repository.listOrganizations(actorOf(req), parseOrThrow(listOrganizationsQuery, req.query)) }));

export const getOrganizationHandler = handler(async (req) => {
  const id = req.params['organizationId'];
  if (!isOrganizationId(id)) throw badId();
  return { body: await repository.getOrganization(actorOf(req), id) };
});

export const changeOrganizationStatusHandler = handler(async (req) => {
  const id = req.params['organizationId'];
  if (!isOrganizationId(id)) throw badId();
  const body = parseOrThrow(organizationStatusBody, req.body);
  return { body: await repository.changeOrganizationStatus(actorOf(req), id, body, auditMeta(req)) };
});

export const listCompanyAdminsHandler = handler(async (req) =>
  ({ body: await repository.listCompanyAdmins(actorOf(req), parseOrThrow(listCompanyAdminsQuery, req.query)) }));

export const changeCompanyAdminStatusHandler = handler(async (req) => {
  const id = req.params['userId'];
  if (!isPositiveBigintId(id)) throw badId();
  const body = parseOrThrow(userStatusBody, req.body);
  return { body: await repository.changeCompanyAdminStatus(actorOf(req), id, body, auditMeta(req)) };
});

export const listPlansHandler = handler(async (req) => ({ body: { items: await repository.listPlans(actorOf(req)) } }));

export const createPlanHandler = handler(async (req) => {
  const body = parseOrThrow(createPlanBody, req.body);
  return { status: 201, body: await repository.createPlan(actorOf(req), body, auditMeta(req)) };
});

export const updatePlanHandler = handler(async (req) => {
  const id = req.params['planId'];
  if (!isPlanId(id)) throw badId();
  const body = parseOrThrow(updatePlanBody, req.body);
  return { body: await repository.updatePlan(actorOf(req), id, body, auditMeta(req)) };
});

export const listAiLimitsHandler = handler(async (req) =>
  ({ body: await repository.listAiLimits(actorOf(req), parseOrThrow(paginationOnlyQuery, req.query)) }));

export const updateLimitsHandler = handler(async (req) => {
  const id = req.params['organizationId'];
  if (!isOrganizationId(id)) throw badId();
  const body = parseOrThrow(updateLimitsBody, req.body);
  return { body: await repository.updateSubscriptionLimits(actorOf(req), id, body, auditMeta(req)) };
});

export const usageHandler = handler(async (req) => ({ body: await repository.getUsage(actorOf(req), parseOrThrow(usageQuery, req.query)) }));

export const listAuditLogsHandler = handler(async (req) =>
  ({ body: await repository.listAuditLogs(actorOf(req), parseOrThrow(listAuditLogsQuery, req.query)) }));

/**
 * Read-only description of the platform's fixed security configuration. There is no settings table yet, so nothing here is
 * editable and nothing is read from the database or the environment (no secret or deployment value can leak).
 */
export const settingsHandler: RequestHandler = (_req, res) => {
  res.status(200).json({
    editable: false,
    note: 'Platform configuration is not editable yet: persistent platform settings need their own reviewed schema change.',
    items: [
      { key: 'tenantIsolation', label: 'Tenant isolation', value: 'Enforced in the database with row-level security (forced).' },
      { key: 'platformAuthentication', label: 'Platform authentication', value: 'Separate platform tokens with their own signing key, rate limited.' },
      { key: 'platformDatabaseAccess', label: 'Platform database access', value: 'Dedicated login with column-level privileges; every action is audited in the same transaction.' },
      { key: 'auditLogging', label: 'Audit log', value: 'Append-only; platform events are attributed to the acting Super Admin.' },
    ],
  });
};

/**
 * Creates an organization and its first Company Admin. The permanent password is typed by the Super Admin (body.admin.password), hashed
 * with Argon2id before anything is stored, and is NEVER returned, logged or written to the audit trail: the response carries no password.
 */
export const createOrganizationHandler = handler(async (req) => {
  const body = parseOrThrow(createOrganizationBody, req.body);
  let adminPasswordHash: string;
  try {
    adminPasswordHash = await hashPassword(body.admin.password);
  } catch {
    throw new ServiceUnavailableError();
  }
  const created = await repository.createOrganization(actorOf(req), {
    companyName: body.companyName, organizationCode: body.organizationCode, contactPerson: body.contactPerson ?? null,
    adminFullName: body.admin.fullName, adminEmail: body.admin.email, adminPasswordHash,
  }, auditMeta(req));
  // Migration 022: the new Company Admin is created with must_change_password = FALSE: the password typed here is the permanent one.
  return { status: 201, body: { ...created, mustChangePassword: false } };
});

export const assignSubscriptionHandler = handler(async (req) => {
  const id = req.params['organizationId'];
  if (!isOrganizationId(id)) throw badId();
  const body = parseOrThrow(assignSubscriptionBody, req.body);
  return { status: 201, body: await repository.assignSubscription(actorOf(req), id, body, auditMeta(req)) };
});

export const updateSubscriptionHandler = handler(async (req) => {
  const id = req.params['organizationId'];
  if (!isOrganizationId(id)) throw badId();
  const body = parseOrThrow(updateSubscriptionBody, req.body);
  return { body: await repository.updateSubscription(actorOf(req), id, body, auditMeta(req)) };
});
