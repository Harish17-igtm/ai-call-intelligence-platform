/**
 * Request validation for the Super Admin (platform) API, with strict Zod schemas: unknown fields are rejected, so a client can
 * never smuggle an actor id, an organization id of its own choosing into a body, a password hash or a role.
 *
 * Limits follow the database: organization ids are the tenant-identifier rule (VARCHAR(50)); status values are exactly the CHECK
 * constraints of migrations 001, 003 and 010; plan and subscription limits are non-negative integers (retention days: at least 1),
 * storage is a whole number of bytes that fits a JavaScript safe integer (BIGINT column).
 */
import { z } from 'zod';
import { isValidOrganizationId, isValidUserId } from '../../common/tenant-identifiers.js';
import { HttpError } from '../../middleware/error.middleware.js';
import { MAX_PASSWORD_BYTES } from '../auth/password.service.js';

export const ORGANIZATION_STATUSES = ['active', 'inactive', 'suspended'] as const;
export const USER_STATUSES = ['active', 'inactive', 'suspended'] as const;
export const PLAN_STATUSES = ['active', 'retired'] as const;
export const MAX_PAGE_SIZE = 100;
export const REASON_MAX_LENGTH = 500;
export const MAX_LIMIT_VALUE = 2_000_000_000; // INTEGER columns
export const MAX_STORAGE_BYTES = Number.MAX_SAFE_INTEGER;

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const text = (max: number) => z.string().trim().min(1).max(max).refine((v) => v.isWellFormed() && !CONTROL_CHARACTER.test(v));

const page = z.coerce.number().int().min(1).max(100_000).default(1);
const pageSize = z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(25);
const organizationId = z.string().refine((v) => isValidOrganizationId(v));

export const listOrganizationsQuery = z.strictObject({
  q: text(100).optional(), status: z.enum(ORGANIZATION_STATUSES).optional(), page, pageSize,
});
export const listCompanyAdminsQuery = z.strictObject({
  q: text(100).optional(), organizationId: organizationId.optional(), status: z.enum(USER_STATUSES).optional(), page, pageSize,
});
export const listAuditLogsQuery = z.strictObject({
  organizationId: organizationId.optional(),
  action: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/).max(100).optional(),
  page, pageSize,
});
export const usageQuery = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(), page, pageSize,
});
export const paginationOnlyQuery = z.strictObject({ page, pageSize });

export const statusChangeBody = (statuses: readonly [string, ...string[]]) =>
  z.strictObject({ status: z.enum(statuses), reason: text(REASON_MAX_LENGTH) });
export const organizationStatusBody = statusChangeBody(ORGANIZATION_STATUSES);
export const userStatusBody = statusChangeBody(USER_STATUSES);

const intLimit = (min: number) => z.number().int().min(min).max(MAX_LIMIT_VALUE).nullable();
const limitFields = {
  maxEmployees: intLimit(0), monthlyAudioMinutes: intLimit(0), monthlyAiAnalyses: intLimit(0), monthlyReports: intLimit(0),
  storageLimitBytes: z.number().int().min(0).max(MAX_STORAGE_BYTES).nullable(), retentionDays: intLimit(1),
};

export const createPlanBody = z.strictObject({
  planCode: z.string().regex(/^[A-Za-z0-9_-]{1,50}$/),
  planName: text(100),
  description: z.string().trim().max(1000).refine((v) => v.isWellFormed() && !CONTROL_CHARACTER.test(v)).nullable().optional(),
  status: z.enum(PLAN_STATUSES).default('active'),
  ...Object.fromEntries(Object.entries(limitFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof limitFields]: z.ZodOptional<(typeof limitFields)[K]> },
});
export const updatePlanBody = z.strictObject({
  planName: text(100).optional(),
  description: z.string().trim().max(1000).refine((v) => v.isWellFormed() && !CONTROL_CHARACTER.test(v)).nullable().optional(),
  status: z.enum(PLAN_STATUSES).optional(),
  ...Object.fromEntries(Object.entries(limitFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof limitFields]: z.ZodOptional<(typeof limitFields)[K]> },
}).refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });
export const updateLimitsBody = z.strictObject({
  ...Object.fromEntries(Object.entries(limitFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof limitFields]: z.ZodOptional<(typeof limitFields)[K]> },
  reason: text(REASON_MAX_LENGTH),
}).refine((v) => Object.keys(v).some((k) => k !== 'reason'), { message: 'at least one limit is required' });

const ORGANIZATION_CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,49}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** A real calendar date written YYYY-MM-DD (the subscription columns are DATE; no time zone is involved). */
export const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; });

/** Same policy as every other password in the system (password-change.service.ts): at least 12 characters, at most MAX_PASSWORD_BYTES bytes. */
export const MIN_ADMIN_PASSWORD_CHARACTERS = 12;
/** The password is NOT trimmed or otherwise altered: it is hashed exactly as typed. */
const adminPassword = z.string().min(MIN_ADMIN_PASSWORD_CHARACTERS)
  .refine((v) => v.isWellFormed() && Buffer.byteLength(v, 'utf8') <= MAX_PASSWORD_BYTES);

export const createOrganizationBody = z.strictObject({
  companyName: text(150),
  organizationCode: z.string().trim().regex(ORGANIZATION_CODE),
  contactPerson: text(150).nullable().optional(),
  admin: z.strictObject({
    fullName: text(150),
    email: z.string().trim().toLowerCase().max(255).regex(EMAIL),
    /** Chosen and typed by the Super Admin; the permanent password of the first Company Admin (stored only as an Argon2id hash). */
    password: adminPassword,
  }),
});

export const assignSubscriptionBody = z.strictObject({
  planId: z.string().refine((v) => isValidUserId(v)),
  startDate: calendarDate,
  endDate: calendarDate.nullable().optional(),
  status: z.enum(['trial', 'active']).default('active'),
}).refine((v) => v.endDate === undefined || v.endDate === null || v.endDate >= v.startDate, { message: 'end date before start date' });

export const updateSubscriptionBody = z.strictObject({
  endDate: calendarDate.nullable().optional(),
  renewalDate: calendarDate.nullable().optional(),
  status: z.enum(['active', 'suspended', 'cancelled', 'expired']).optional(),
  reason: text(REASON_MAX_LENGTH),
}).refine((v) => v.endDate !== undefined || v.renewalDate !== undefined || v.status !== undefined, { message: 'nothing to change' });

export const isOrganizationId = (value: unknown): value is string => typeof value === 'string' && isValidOrganizationId(value);
export const isPositiveBigintId = (value: unknown): value is string => isValidUserId(value);
export const isPlanId = isPositiveBigintId;

/** Parses or answers 400 in the standard error shape. The message never echoes the offending value. */
export function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid.');
  }
  return result.data;
}

/** Escapes LIKE wildcards so a search term is matched literally (the SQL uses ESCAPE '\'). */
export const escapeLike = (term: string): string => term.replace(/[\\%_]/g, (c) => `\\${c}`);
