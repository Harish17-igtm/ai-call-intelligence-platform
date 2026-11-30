/**
 * Platform (Super Admin) data access. The ONLY module allowed to call withPlatformActorTransaction (design D10;
 * tests/unit/platform-import-boundary.test.ts). Every operation, read or write:
 *   - runs in one transaction on the private platform pool;
 *   - has the database re-verify that the connection is the platform identity and the actor an active Super Admin;
 *   - uses only the column-level privileges granted to ai_call_platform by migration 019
 *     (see docs/SECURITY/platform-endpoint-permission-matrix.md; a query needing more fails closed with "permission denied");
 *   - passes every value as a bound parameter (no string-built SQL values).
 * Every write inserts its audit row in the SAME transaction through insertPlatformAudit: if the audit insert fails, the
 * business change is rolled back with it.
 */
import { withPlatformActorTransaction, type PlatformActorId, type TransactionQueryClient } from '../../database/connection.js';
import { HttpError } from '../../middleware/error.middleware.js';
import { escapeLike } from './platform.validation.js';

export interface AuditMeta { readonly ipAddress: string | null; readonly userAgent: string | null }
export interface Page { readonly page: number; readonly pageSize: number }
export interface Paged<T> { readonly items: T[]; readonly page: number; readonly pageSize: number; readonly total: number }

type Row = Record<string, unknown>;
const rowsOf = async (client: TransactionQueryClient, sql: string, values: readonly unknown[] = []): Promise<Row[]> =>
  (await client.query<Row>(sql, values)).rows;
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? null : String(v));
const offsetOf = (p: Page): number => (p.page - 1) * p.pageSize;
const notFound = (what: string): HttpError => new HttpError(404, 'NOT_FOUND', `${what} was not found.`);

// ------------------------------------------------------------------------------------------------------------------
// audit (same transaction as the change)
// ------------------------------------------------------------------------------------------------------------------
export const PLATFORM_AUDIT_SQL =
  'INSERT INTO public.audit_logs (organization_id, actor_type, user_id, action, entity_type, entity_id, description, details, ip_address, user_agent) ' +
  "VALUES ($1, 'user', $2::bigint, $3, $4, $5, $6, $7::jsonb, $8::inet, $9)";

export async function insertPlatformAudit(
  client: TransactionQueryClient,
  actor: PlatformActorId,
  event: { organizationId: string | null; action: string; entityType: string; entityId: string; description: string; details: Record<string, unknown> },
  meta: AuditMeta,
): Promise<void> {
  await client.query(PLATFORM_AUDIT_SQL, [
    event.organizationId, actor, event.action, event.entityType, event.entityId, event.description,
    JSON.stringify(event.details), meta.ipAddress, meta.userAgent === null ? null : meta.userAgent.slice(0, 1000),
  ]);
}

// ------------------------------------------------------------------------------------------------------------------
// overview
// ------------------------------------------------------------------------------------------------------------------
export const OVERVIEW_SQL =
  'SELECT ' +
  '(SELECT count(*) FROM public.organizations) AS organizations_total, ' +
  "(SELECT count(*) FROM public.organizations WHERE status = 'active') AS organizations_active, " +
  "(SELECT count(*) FROM public.organizations WHERE status = 'inactive') AS organizations_inactive, " +
  "(SELECT count(*) FROM public.organizations WHERE status = 'suspended') AS organizations_suspended, " +
  "(SELECT count(*) FROM public.users u JOIN public.roles r ON r.role_id = u.role_id WHERE r.role_code = 'COMPANY_ADMIN' AND u.status = 'active') AS company_admins_active, " +
  '(SELECT count(*) FROM public.employees) AS employees_total, ' +
  '(SELECT count(*) FROM public.call_recordings WHERE deleted_at IS NULL) AS recordings_total, ' +
  "(SELECT count(*) FROM public.call_recordings WHERE deleted_at IS NULL AND created_at >= date_trunc('month', now())) AS recordings_this_month, " +
  '(SELECT coalesce(sum(file_size_bytes), 0) FROM public.call_recordings WHERE deleted_at IS NULL) AS storage_bytes, ' +
  "(SELECT coalesce(sum(duration_seconds), 0) FROM public.call_recordings WHERE deleted_at IS NULL AND created_at >= date_trunc('month', now())) AS audio_seconds_this_month, " +
  "(SELECT count(*) FROM public.call_recordings WHERE deleted_at IS NULL AND duration_seconds IS NULL AND created_at >= date_trunc('month', now())) AS recordings_without_duration_this_month";
export const SUBSCRIPTION_COUNTS_SQL = 'SELECT status, count(*) AS n FROM public.organization_subscriptions GROUP BY status ORDER BY status';

export function getOverview(actor: PlatformActorId) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [o] = await rowsOf(client, OVERVIEW_SQL);
    const subs = await rowsOf(client, SUBSCRIPTION_COUNTS_SQL);
    return {
      organizations: { total: num(o?.['organizations_total']), active: num(o?.['organizations_active']), inactive: num(o?.['organizations_inactive']), suspended: num(o?.['organizations_suspended']) },
      companyAdminsActive: num(o?.['company_admins_active']),
      employeesTotal: num(o?.['employees_total']),
      recordings: { total: num(o?.['recordings_total']), thisMonth: num(o?.['recordings_this_month']) },
      storageBytes: str(o?.['storage_bytes']) ?? '0',
      audioMinutesThisMonth: Math.round(num(o?.['audio_seconds_this_month']) / 60),
      /** Recordings of this month whose length is unknown (not measurable, or uploaded before durations were recorded): the audio minutes above do not include them. */
      recordingsWithoutDurationThisMonth: num(o?.['recordings_without_duration_this_month']),
      subscriptionsByStatus: Object.fromEntries(subs.map((s) => [String(s['status']), num(s['n'])])),
    };
  });
}

// ------------------------------------------------------------------------------------------------------------------
// organizations
// ------------------------------------------------------------------------------------------------------------------
const ORG_FILTER =
  "WHERE ($1::text IS NULL OR o.status = $1::text) " +
  "AND ($2::text IS NULL OR o.company_name ILIKE '%' || $2::text || '%' ESCAPE '\\' OR o.organization_code ILIKE '%' || $2::text || '%' ESCAPE '\\')";
export const ORGANIZATIONS_COUNT_SQL = `SELECT count(*) AS n FROM public.organizations o ${ORG_FILTER}`;
export const ORGANIZATIONS_LIST_SQL =
  'SELECT o.organization_id, o.company_name, o.organization_code, o.contact_person, o.email, o.phone, o.status, o.created_at, o.updated_at, ' +
  's.status AS subscription_status, p.plan_name, p.plan_code, ' +
  '(SELECT count(*) FROM public.employees e WHERE e.organization_id = o.organization_id) AS employee_count ' +
  'FROM public.organizations o ' +
  "LEFT JOIN public.organization_subscriptions s ON s.organization_id = o.organization_id AND s.status IN ('trial', 'active', 'suspended') " +
  'LEFT JOIN public.subscription_plans p ON p.plan_id = s.plan_id ' +
  `${ORG_FILTER} ORDER BY o.company_name, o.organization_id LIMIT $3 OFFSET $4`;

const orgSummary = (r: Row) => ({
  organizationId: String(r['organization_id']), companyName: String(r['company_name']), organizationCode: String(r['organization_code']),
  contactPerson: str(r['contact_person']), email: str(r['email']), phone: str(r['phone']), status: String(r['status']),
  createdAt: iso(r['created_at']), updatedAt: iso(r['updated_at']),
  subscriptionStatus: str(r['subscription_status']), planName: str(r['plan_name']), planCode: str(r['plan_code']), employeeCount: num(r['employee_count']),
});

export function listOrganizations(actor: PlatformActorId, q: Page & { q?: string | undefined; status?: string | undefined }): Promise<Paged<ReturnType<typeof orgSummary>>> {
  return withPlatformActorTransaction(actor, async (client) => {
    const filter = [q.status ?? null, q.q === undefined ? null : escapeLike(q.q)];
    const [c] = await rowsOf(client, ORGANIZATIONS_COUNT_SQL, filter);
    const rows = await rowsOf(client, ORGANIZATIONS_LIST_SQL, [...filter, q.pageSize, offsetOf(q)]);
    return { items: rows.map(orgSummary), page: q.page, pageSize: q.pageSize, total: num(c?.['n']) };
  });
}

export const ORGANIZATION_DETAIL_SQL =
  'SELECT o.organization_id, o.company_name, o.organization_code, o.contact_person, o.email, o.phone, o.status, o.created_at, o.updated_at, ' +
  's.status AS subscription_status, p.plan_name, p.plan_code, ' +
  '(SELECT count(*) FROM public.employees e WHERE e.organization_id = o.organization_id) AS employee_count ' +
  'FROM public.organizations o ' +
  "LEFT JOIN public.organization_subscriptions s ON s.organization_id = o.organization_id AND s.status IN ('trial', 'active', 'suspended') " +
  'LEFT JOIN public.subscription_plans p ON p.plan_id = s.plan_id WHERE o.organization_id = $1';
export const ORG_ADMINS_SQL =
  'SELECT u.user_id::text AS user_id, u.full_name, u.email, u.status, u.last_login_at, u.created_at FROM public.users u ' +
  "JOIN public.roles r ON r.role_id = u.role_id AND r.role_code = 'COMPANY_ADMIN' WHERE u.organization_id = $1 ORDER BY u.full_name, u.user_id";
export const ORG_SUBSCRIPTION_SQL =
  // DATE columns come back as plain YYYY-MM-DD text: a JavaScript Date would shift the day in some time zones
  "SELECT s.subscription_id::text AS subscription_id, s.status, to_char(s.start_date, 'YYYY-MM-DD') AS start_date, to_char(s.end_date, 'YYYY-MM-DD') AS end_date, to_char(s.renewal_date, 'YYYY-MM-DD') AS renewal_date, s.max_employees, s.monthly_audio_minutes, " +
  's.storage_limit_bytes, s.monthly_ai_analyses, s.monthly_reports, s.retention_days, p.plan_id::text AS plan_id, p.plan_code, p.plan_name ' +
  "FROM public.organization_subscriptions s JOIN public.subscription_plans p ON p.plan_id = s.plan_id WHERE s.organization_id = $1 AND s.status IN ('trial', 'active', 'suspended')";
export const ORG_USAGE_TOTALS_SQL =
  'SELECT (SELECT count(*) FROM public.call_recordings c WHERE c.organization_id = $1 AND c.deleted_at IS NULL) AS recordings, ' +
  '(SELECT coalesce(sum(c.file_size_bytes), 0) FROM public.call_recordings c WHERE c.organization_id = $1 AND c.deleted_at IS NULL) AS storage_bytes';

const limitsOf = (s: Row) => ({
  maxEmployees: s['max_employees'] === null ? null : num(s['max_employees']), monthlyAudioMinutes: s['monthly_audio_minutes'] === null ? null : num(s['monthly_audio_minutes']),
  storageLimitBytes: s['storage_limit_bytes'] === null ? null : String(s['storage_limit_bytes']), monthlyAiAnalyses: s['monthly_ai_analyses'] === null ? null : num(s['monthly_ai_analyses']),
  monthlyReports: s['monthly_reports'] === null ? null : num(s['monthly_reports']), retentionDays: s['retention_days'] === null ? null : num(s['retention_days']),
});

export function getOrganization(actor: PlatformActorId, organizationId: string) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [o] = await rowsOf(client, ORGANIZATION_DETAIL_SQL, [organizationId]);
    if (o === undefined) throw notFound('The organization');
    const admins = await rowsOf(client, ORG_ADMINS_SQL, [organizationId]);
    const [sub] = await rowsOf(client, ORG_SUBSCRIPTION_SQL, [organizationId]);
    const [usage] = await rowsOf(client, ORG_USAGE_TOTALS_SQL, [organizationId]);
    return {
      ...orgSummary(o),
      companyAdmins: admins.map((a) => ({ userId: String(a['user_id']), fullName: String(a['full_name']), email: String(a['email']), status: String(a['status']), lastLoginAt: iso(a['last_login_at']), createdAt: iso(a['created_at']) })),
      subscription: sub === undefined ? null : { subscriptionId: String(sub['subscription_id']), status: String(sub['status']), startDate: iso(sub['start_date']), endDate: iso(sub['end_date']), renewalDate: iso(sub['renewal_date']), plan: { planId: String(sub['plan_id']), planCode: String(sub['plan_code']), planName: String(sub['plan_name']) }, limits: limitsOf(sub) },
      usage: { recordings: num(usage?.['recordings']), storageBytes: str(usage?.['storage_bytes']) ?? '0' },
    };
  });
}

export function changeOrganizationStatus(actor: PlatformActorId, organizationId: string, change: { status: string; reason: string }, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [current] = await rowsOf(client, 'SELECT organization_id, status FROM public.organizations WHERE organization_id = $1 FOR UPDATE', [organizationId]);
    if (current === undefined) throw notFound('The organization');
    if (current['status'] === change.status) throw new HttpError(409, 'CONFLICT', 'The organization already has that status.');
    await client.query('UPDATE public.organizations SET status = $2, updated_at = now() WHERE organization_id = $1', [organizationId, change.status]);
    await insertPlatformAudit(client, actor, {
      organizationId, action: 'platform.organization.status_changed', entityType: 'organization', entityId: organizationId,
      description: change.reason, details: { from: String(current['status']), to: change.status },
    }, meta);
    return { organizationId, previousStatus: String(current['status']), status: change.status };
  });
}

// ------------------------------------------------------------------------------------------------------------------
// company admins
// ------------------------------------------------------------------------------------------------------------------
const ADMIN_FILTER =
  "WHERE ($1::text IS NULL OR u.status = $1::text) AND ($2::text IS NULL OR u.organization_id = $2::text) " +
  "AND ($3::text IS NULL OR u.full_name ILIKE '%' || $3::text || '%' ESCAPE '\\' OR u.email ILIKE '%' || $3::text || '%' ESCAPE '\\')";
const ADMIN_FROM =
  "FROM public.users u JOIN public.roles r ON r.role_id = u.role_id AND r.role_code = 'COMPANY_ADMIN' JOIN public.organizations o ON o.organization_id = u.organization_id";
export const ADMINS_COUNT_SQL = `SELECT count(*) AS n ${ADMIN_FROM} ${ADMIN_FILTER}`;
export const ADMINS_LIST_SQL =
  `SELECT u.user_id::text AS user_id, u.organization_id, o.company_name, u.full_name, u.email, u.status, u.last_login_at, u.created_at ${ADMIN_FROM} ${ADMIN_FILTER} ` +
  'ORDER BY o.company_name, u.full_name, u.user_id LIMIT $4 OFFSET $5';

export function listCompanyAdmins(actor: PlatformActorId, q: Page & { q?: string | undefined; status?: string | undefined; organizationId?: string | undefined }) {
  return withPlatformActorTransaction(actor, async (client) => {
    const filter = [q.status ?? null, q.organizationId ?? null, q.q === undefined ? null : escapeLike(q.q)];
    const [c] = await rowsOf(client, ADMINS_COUNT_SQL, filter);
    const rows = await rowsOf(client, ADMINS_LIST_SQL, [...filter, q.pageSize, offsetOf(q)]);
    return {
      items: rows.map((r) => ({ userId: String(r['user_id']), organizationId: String(r['organization_id']), companyName: String(r['company_name']), fullName: String(r['full_name']), email: String(r['email']), status: String(r['status']), lastLoginAt: iso(r['last_login_at']), createdAt: iso(r['created_at']) })),
      page: q.page, pageSize: q.pageSize, total: num(c?.['n']),
    } satisfies Paged<Record<string, unknown>>;
  });
}

export function changeCompanyAdminStatus(actor: PlatformActorId, userId: string, change: { status: string; reason: string }, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [current] = await rowsOf(client,
      "SELECT u.user_id, u.organization_id, u.status FROM public.users u JOIN public.roles r ON r.role_id = u.role_id AND r.role_code = 'COMPANY_ADMIN' WHERE u.user_id = $1::bigint FOR UPDATE OF u", [userId]);
    if (current === undefined) throw notFound('The company administrator');
    if (current['status'] === change.status) throw new HttpError(409, 'CONFLICT', 'The account already has that status.');
    await client.query('UPDATE public.users SET status = $2, updated_at = now() WHERE user_id = $1::bigint', [userId, change.status]);
    await insertPlatformAudit(client, actor, {
      organizationId: str(current['organization_id']), action: 'platform.company_admin.status_changed', entityType: 'user', entityId: userId,
      description: change.reason, details: { from: String(current['status']), to: change.status },
    }, meta);
    return { userId, previousStatus: String(current['status']), status: change.status };
  });
}

// ------------------------------------------------------------------------------------------------------------------
// subscription plans and limits
// ------------------------------------------------------------------------------------------------------------------
export const PLANS_LIST_SQL =
  'SELECT p.plan_id::text AS plan_id, p.plan_code, p.plan_name, p.description, p.status, p.max_employees, p.monthly_audio_minutes, p.storage_limit_bytes, ' +
  'p.monthly_ai_analyses, p.monthly_reports, p.retention_days, p.created_at, p.updated_at, ' +
  "(SELECT count(*) FROM public.organization_subscriptions s WHERE s.plan_id = p.plan_id AND s.status IN ('trial', 'active', 'suspended')) AS organizations_using " +
  'FROM public.subscription_plans p ORDER BY p.plan_code';
const planOf = (p: Row) => ({
  planId: String(p['plan_id']), planCode: String(p['plan_code']), planName: String(p['plan_name']), description: str(p['description']), status: String(p['status']),
  limits: limitsOf(p), createdAt: iso(p['created_at']), updatedAt: iso(p['updated_at']),
});

export function listPlans(actor: PlatformActorId) {
  return withPlatformActorTransaction(actor, async (client) =>
    (await rowsOf(client, PLANS_LIST_SQL)).map((p) => ({ ...planOf(p), organizationsUsing: num(p['organizations_using']) })));
}

const LIMIT_COLUMNS: Readonly<Record<string, string>> = {
  maxEmployees: 'max_employees', monthlyAudioMinutes: 'monthly_audio_minutes', storageLimitBytes: 'storage_limit_bytes',
  monthlyAiAnalyses: 'monthly_ai_analyses', monthlyReports: 'monthly_reports', retentionDays: 'retention_days',
};
const PLAN_RETURNING =
  'RETURNING plan_id::text AS plan_id, plan_code, plan_name, description, status, max_employees, monthly_audio_minutes, storage_limit_bytes, monthly_ai_analyses, monthly_reports, retention_days, created_at, updated_at';

export function createPlan(actor: PlatformActorId, b: Record<string, unknown>, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    let rows: Row[];
    try {
      rows = await rowsOf(client,
        'INSERT INTO public.subscription_plans (plan_code, plan_name, description, status, max_employees, monthly_audio_minutes, storage_limit_bytes, monthly_ai_analyses, monthly_reports, retention_days) ' +
        `VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ${PLAN_RETURNING}`,
        [b['planCode'], b['planName'], b['description'] ?? null, b['status'], b['maxEmployees'] ?? null, b['monthlyAudioMinutes'] ?? null, b['storageLimitBytes'] ?? null,
          b['monthlyAiAnalyses'] ?? null, b['monthlyReports'] ?? null, b['retentionDays'] ?? null]);
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') throw new HttpError(409, 'CONFLICT', 'A plan with that code already exists.');
      throw error;
    }
    const plan = planOf(rows[0] ?? {});
    await insertPlatformAudit(client, actor, {
      organizationId: null, action: 'platform.subscription_plan.created', entityType: 'subscription_plan', entityId: plan.planId,
      description: `Plan ${plan.planCode} created`, details: { planCode: plan.planCode, status: plan.status },
    }, meta);
    return plan;
  });
}

export function updatePlan(actor: PlatformActorId, planId: string, b: Record<string, unknown>, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [before] = await rowsOf(client, 'SELECT plan_id, plan_code, plan_name, description, status FROM public.subscription_plans WHERE plan_id = $1::bigint FOR UPDATE', [planId]);
    if (before === undefined) throw notFound('The plan');
    const sets: string[] = []; const values: unknown[] = [planId]; const changed: string[] = [];
    const add = (column: string, key: string, value: unknown): void => { values.push(value ?? null); sets.push(`${column} = $${values.length}`); changed.push(key); };
    if ('planName' in b) add('plan_name', 'planName', b['planName']);
    if ('description' in b) add('description', 'description', b['description']);
    if ('status' in b) add('status', 'status', b['status']);
    for (const [key, column] of Object.entries(LIMIT_COLUMNS)) if (key in b) add(column, key, b[key]);
    if (sets.length === 0) throw new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid.');
    const rows = await rowsOf(client, `UPDATE public.subscription_plans SET ${sets.join(', ')}, updated_at = now() WHERE plan_id = $1::bigint ${PLAN_RETURNING}`, values);
    const plan = planOf(rows[0] ?? {});
    await insertPlatformAudit(client, actor, {
      organizationId: null, action: 'platform.subscription_plan.updated', entityType: 'subscription_plan', entityId: planId,
      description: `Plan ${plan.planCode} updated`, details: { changedFields: changed, statusFrom: String(before['status']), statusTo: plan.status },
    }, meta);
    return plan;
  });
}

/**
 * No AI analysis feature exists yet and nothing writes public.usage_logs, so an AI-analysis count would always read 0 and look like
 * "no usage". Until usage is really recorded the API says so explicitly with null (the pages show "Not tracked yet").
 */
export const AI_ANALYSES_NOT_TRACKED = null;

export const AI_LIMITS_COUNT_SQL = "SELECT count(*) AS n FROM public.organization_subscriptions s WHERE s.status IN ('trial', 'active', 'suspended')";
export const AI_LIMITS_LIST_SQL =
  'SELECT o.organization_id, o.company_name, s.status, p.plan_name, s.max_employees, s.monthly_audio_minutes, s.storage_limit_bytes, s.monthly_ai_analyses, s.monthly_reports, s.retention_days ' +
  "FROM public.organization_subscriptions s JOIN public.organizations o ON o.organization_id = s.organization_id JOIN public.subscription_plans p ON p.plan_id = s.plan_id " +
  "WHERE s.status IN ('trial', 'active', 'suspended') ORDER BY o.company_name, o.organization_id LIMIT $1 OFFSET $2";

export function listAiLimits(actor: PlatformActorId, q: Page) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [c] = await rowsOf(client, AI_LIMITS_COUNT_SQL);
    const rows = await rowsOf(client, AI_LIMITS_LIST_SQL, [q.pageSize, offsetOf(q)]);
    return {
      items: rows.map((r) => ({ organizationId: String(r['organization_id']), companyName: String(r['company_name']), subscriptionStatus: String(r['status']), planName: String(r['plan_name']), limits: limitsOf(r), aiAnalysesUsedThisMonth: AI_ANALYSES_NOT_TRACKED })),
      page: q.page, pageSize: q.pageSize, total: num(c?.['n']),
    };
  });
}

export function updateSubscriptionLimits(actor: PlatformActorId, organizationId: string, b: Record<string, unknown>, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [before] = await rowsOf(client,
      'SELECT subscription_id, max_employees, monthly_audio_minutes, storage_limit_bytes, monthly_ai_analyses, monthly_reports, retention_days FROM public.organization_subscriptions ' +
      "WHERE organization_id = $1 AND status IN ('trial', 'active', 'suspended') FOR UPDATE", [organizationId]);
    if (before === undefined) throw notFound('A current subscription for the organization');
    const sets: string[] = []; const values: unknown[] = [organizationId]; const changed: string[] = [];
    for (const [key, column] of Object.entries(LIMIT_COLUMNS)) if (key in b) { values.push(b[key] ?? null); sets.push(`${column} = $${values.length}`); changed.push(key); }
    if (sets.length === 0) throw new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid.');
    const rows = await rowsOf(client,
      `UPDATE public.organization_subscriptions SET ${sets.join(', ')}, updated_at = now() WHERE organization_id = $1 AND status IN ('trial', 'active', 'suspended') ` +
      'RETURNING max_employees, monthly_audio_minutes, storage_limit_bytes, monthly_ai_analyses, monthly_reports, retention_days', values);
    const after = limitsOf(rows[0] ?? {});
    await insertPlatformAudit(client, actor, {
      organizationId, action: 'platform.subscription_limits.updated', entityType: 'organization_subscription', entityId: String(before['subscription_id']),
      description: String(b['reason']), details: { changedFields: changed, before: limitsOf(before), after },
    }, meta);
    return { organizationId, limits: after };
  });
}

// ------------------------------------------------------------------------------------------------------------------
// usage and audit history
// ------------------------------------------------------------------------------------------------------------------
export const USAGE_COUNT_SQL = 'SELECT count(*) AS n FROM public.organizations';
export const USAGE_LIST_SQL =
  'SELECT o.organization_id, o.company_name, o.status, ' +
  '(SELECT count(*) FROM public.employees e WHERE e.organization_id = o.organization_id) AS employees, ' +
  '(SELECT coalesce(sum(c.file_size_bytes), 0) FROM public.call_recordings c WHERE c.organization_id = o.organization_id AND c.deleted_at IS NULL) AS storage_bytes, ' +
  '(SELECT count(*) FROM public.call_recordings c WHERE c.organization_id = o.organization_id AND c.deleted_at IS NULL AND c.created_at >= $1::timestamptz AND c.created_at < ($1::timestamptz + interval \'1 month\')) AS recordings_in_month, ' +
  // Audio minutes use the same definition as the platform overview (D4): the recorded durations of the recordings that are not deleted, rounded to whole minutes.
  '(SELECT round(coalesce(sum(c.duration_seconds), 0) / 60.0) FROM public.call_recordings c WHERE c.organization_id = o.organization_id AND c.deleted_at IS NULL AND c.created_at >= $1::timestamptz AND c.created_at < ($1::timestamptz + interval \'1 month\')) AS audio_minutes, ' +
  '(SELECT count(*) FROM public.call_recordings c WHERE c.organization_id = o.organization_id AND c.deleted_at IS NULL AND c.duration_seconds IS NULL AND c.created_at >= $1::timestamptz AND c.created_at < ($1::timestamptz + interval \'1 month\')) AS recordings_without_duration ' +
  'FROM public.organizations o ORDER BY o.company_name, o.organization_id LIMIT $2 OFFSET $3';

export function getUsage(actor: PlatformActorId, q: Page & { month?: string | undefined }) {
  const monthStart = `${q.month ?? new Date().toISOString().slice(0, 7)}-01T00:00:00Z`;
  return withPlatformActorTransaction(actor, async (client) => {
    const [c] = await rowsOf(client, USAGE_COUNT_SQL);
    const rows = await rowsOf(client, USAGE_LIST_SQL, [monthStart, q.pageSize, offsetOf(q)]);
    return {
      month: monthStart.slice(0, 7),
      items: rows.map((r) => ({ organizationId: String(r['organization_id']), companyName: String(r['company_name']), status: String(r['status']), employees: num(r['employees']), storageBytes: String(r['storage_bytes']), recordingsInMonth: num(r['recordings_in_month']), audioMinutes: num(r['audio_minutes']), recordingsWithoutDuration: num(r['recordings_without_duration']), aiAnalyses: AI_ANALYSES_NOT_TRACKED })),
      page: q.page, pageSize: q.pageSize, total: num(c?.['n']),
    };
  });
}

const AUDIT_FILTER = 'WHERE ($1::text IS NULL OR a.organization_id = $1::text) AND ($2::text IS NULL OR a.action = $2::text OR starts_with(a.action, $2::text || \'.\'))';
export const AUDIT_COUNT_SQL = `SELECT count(*) AS n FROM public.audit_logs a ${AUDIT_FILTER}`;
export const AUDIT_LIST_SQL =
  'SELECT a.audit_log_id::text AS audit_log_id, a.organization_id, a.actor_type, a.user_id::text AS user_id, u.full_name AS actor_name, a.action, a.entity_type, a.entity_id, a.description, a.created_at ' +
  `FROM public.audit_logs a LEFT JOIN public.users u ON u.user_id = a.user_id ${AUDIT_FILTER} ORDER BY a.audit_log_id DESC LIMIT $3 OFFSET $4`;

export function listAuditLogs(actor: PlatformActorId, q: Page & { organizationId?: string | undefined; action?: string | undefined }) {
  return withPlatformActorTransaction(actor, async (client) => {
    const filter = [q.organizationId ?? null, q.action ?? null];
    const [c] = await rowsOf(client, AUDIT_COUNT_SQL, filter);
    const rows = await rowsOf(client, AUDIT_LIST_SQL, [...filter, q.pageSize, offsetOf(q)]);
    return {
      items: rows.map((r) => ({ auditLogId: String(r['audit_log_id']), organizationId: str(r['organization_id']), actorType: String(r['actor_type']), userId: str(r['user_id']), actorName: str(r['actor_name']), action: String(r['action']), entityType: str(r['entity_type']), entityId: str(r['entity_id']), description: str(r['description']), createdAt: iso(r['created_at']) })),
      page: q.page, pageSize: q.pageSize, total: num(c?.['n']),
    };
  });
}

// ------------------------------------------------------------------------------------------------------------------
// organization + first Company Admin, subscription assignment and changes (migration 020: restricted SECURITY DEFINER functions)
// ------------------------------------------------------------------------------------------------------------------
const pgCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : undefined;

/** Maps the fixed SQLSTATE codes of the provisioning functions to safe answers; anything else is passed on unchanged. */
function provisioningError(error: unknown, duplicate: string, notFoundText: string): unknown {
  switch (pgCode(error)) {
    case '23505': return new HttpError(409, 'CONFLICT', duplicate);
    case '22023': return new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid.');
    case 'P0002': return new HttpError(404, 'NOT_FOUND', notFoundText);
    case '23514': return new HttpError(409, 'CONFLICT', 'That change is not allowed for this subscription.');
    default: return error;
  }
}

export interface NewOrganization {
  readonly companyName: string; readonly organizationCode: string; readonly contactPerson: string | null;
  readonly adminFullName: string; readonly adminEmail: string;
  /** Argon2id hash of the administrator's password (typed by the Super Admin). The password itself never reaches this module. */
  readonly adminPasswordHash: string;
}

export const CREATE_ORGANIZATION_SQL =
  'SELECT out_organization_id, out_admin_user_id::text AS out_admin_user_id FROM public.platform_create_organization($1, $2, $3, $4, $5, $6)';

/** Creates the organization and its first Company Admin in ONE transaction together with the audit row: any failure rolls back all three. */
export function createOrganization(actor: PlatformActorId, input: NewOrganization, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    let row: Row | undefined;
    try {
      [row] = await rowsOf(client, CREATE_ORGANIZATION_SQL,
        [input.companyName, input.organizationCode, input.contactPerson, input.adminFullName, input.adminEmail, input.adminPasswordHash]);
    } catch (error: unknown) {
      throw provisioningError(error, 'An organization with that code already exists.', 'The organization was not found.');
    }
    if (row === undefined) throw new Error('organization creation returned no row');
    const organizationId = String(row['out_organization_id']);
    const adminUserId = String(row['out_admin_user_id']);
    await insertPlatformAudit(client, actor, {
      organizationId, action: 'platform.organization.created', entityType: 'organization', entityId: organizationId,
      description: `Organization ${input.organizationCode} created with its first company administrator`,
      details: { organizationCode: input.organizationCode, adminUserId, mustChangePassword: false },
    }, meta);
    return { organizationId, organizationCode: input.organizationCode, companyName: input.companyName, admin: { userId: adminUserId, fullName: input.adminFullName, email: input.adminEmail } };
  });
}

export const ASSIGN_SUBSCRIPTION_SQL =
  'SELECT out_subscription_id::text AS out_subscription_id FROM public.platform_assign_subscription($1, $2::bigint, $3::date, $4::date, $5)';

export function assignSubscription(actor: PlatformActorId, organizationId: string, b: { planId: string; startDate: string; endDate?: string | null | undefined; status: string }, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    let row: Row | undefined;
    try {
      [row] = await rowsOf(client, ASSIGN_SUBSCRIPTION_SQL, [organizationId, b.planId, b.startDate, b.endDate ?? null, b.status]);
    } catch (error: unknown) {
      throw provisioningError(error, 'This organization already has a current subscription.', 'The organization or the plan was not found.');
    }
    if (row === undefined) throw new Error('subscription assignment returned no row');
    const subscriptionId = String(row['out_subscription_id']);
    await insertPlatformAudit(client, actor, {
      organizationId, action: 'platform.subscription.assigned', entityType: 'organization_subscription', entityId: subscriptionId,
      description: `Plan ${b.planId} assigned (${b.status})`, details: { planId: b.planId, startDate: b.startDate, endDate: b.endDate ?? null, status: b.status },
    }, meta);
    return { organizationId, subscriptionId };
  });
}

export const CURRENT_SUBSCRIPTION_DATES_SQL =
  "SELECT s.status, to_char(s.end_date, 'YYYY-MM-DD') AS end_date, to_char(s.renewal_date, 'YYYY-MM-DD') AS renewal_date FROM public.organization_subscriptions s " +
  "WHERE s.organization_id = $1 AND s.status IN ('trial', 'active', 'suspended')";
export const UPDATE_SUBSCRIPTION_SQL =
  "SELECT out_subscription_id::text AS out_subscription_id, out_status, to_char(out_start_date, 'YYYY-MM-DD') AS out_start_date, to_char(out_end_date, 'YYYY-MM-DD') AS out_end_date, " +
  "to_char(out_renewal_date, 'YYYY-MM-DD') AS out_renewal_date FROM public.platform_update_subscription($1, $2::boolean, $3::date, $4::boolean, $5::date, $6)";

export function updateSubscription(actor: PlatformActorId, organizationId: string, b: { endDate?: string | null | undefined; renewalDate?: string | null | undefined; status?: string | undefined; reason: string }, meta: AuditMeta) {
  return withPlatformActorTransaction(actor, async (client) => {
    const [before] = await rowsOf(client, CURRENT_SUBSCRIPTION_DATES_SQL, [organizationId]);
    if (before === undefined) throw notFound('A current subscription for the organization');
    let row: Row | undefined;
    try {
      [row] = await rowsOf(client, UPDATE_SUBSCRIPTION_SQL,
        [organizationId, b.endDate !== undefined, b.endDate ?? null, b.renewalDate !== undefined, b.renewalDate ?? null, b.status ?? null]);
    } catch (error: unknown) {
      throw provisioningError(error, 'The subscription could not be changed.', 'A current subscription for the organization was not found.');
    }
    if (row === undefined) throw new Error('subscription change returned no row');
    const after = { status: String(row['out_status']), endDate: str(row['out_end_date']), renewalDate: str(row['out_renewal_date']) };
    await insertPlatformAudit(client, actor, {
      organizationId, action: 'platform.subscription.updated', entityType: 'organization_subscription', entityId: String(row['out_subscription_id']),
      description: b.reason,
      details: { statusFrom: String(before['status']), statusTo: after.status, endDateFrom: str(before['end_date']), endDateTo: after.endDate, renewalDateFrom: str(before['renewal_date']), renewalDateTo: after.renewalDate },
    }, meta);
    return { organizationId, subscriptionId: String(row['out_subscription_id']), ...after, startDate: str(row['out_start_date']) };
  });
}
