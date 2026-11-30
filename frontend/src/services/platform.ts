import { UnexpectedResponseError } from "./api";
import { authorizedRequest } from "./auth";

/**
 * Super Admin (platform) API client. Every call goes through authorizedRequest, so it carries the in-memory PLATFORM token only,
 * and a 401 ends the session. Responses are checked for the expected shape before the pages use them.
 * Nothing here can name the acting user: the server derives the actor from the token.
 */

export interface Paged<T> { readonly items: readonly T[]; readonly page: number; readonly pageSize: number; readonly total: number }
export interface Limits {
  readonly maxEmployees: number | null; readonly monthlyAudioMinutes: number | null; readonly storageLimitBytes: string | null;
  readonly monthlyAiAnalyses: number | null; readonly monthlyReports: number | null; readonly retentionDays: number | null;
}
export interface OrganizationSummary {
  readonly organizationId: string; readonly companyName: string; readonly organizationCode: string; readonly contactPerson: string | null;
  readonly email: string | null; readonly phone: string | null; readonly status: string; readonly createdAt: string | null; readonly updatedAt: string | null;
  readonly subscriptionStatus: string | null; readonly planName: string | null; readonly planCode: string | null; readonly employeeCount: number;
}
export interface CompanyAdminRow {
  readonly userId: string; readonly organizationId: string; readonly companyName: string; readonly fullName: string; readonly email: string;
  readonly status: string; readonly lastLoginAt: string | null; readonly createdAt: string | null;
}
export interface OrganizationDetail extends OrganizationSummary {
  readonly companyAdmins: readonly { userId: string; fullName: string; email: string; status: string; lastLoginAt: string | null; createdAt: string | null }[];
  readonly subscription: null | { subscriptionId: string; status: string; startDate: string | null; endDate: string | null; renewalDate: string | null; plan: { planId: string; planCode: string; planName: string }; limits: Limits };
  readonly usage: { readonly recordings: number; readonly storageBytes: string };
}
export interface PlanRow {
  readonly planId: string; readonly planCode: string; readonly planName: string; readonly description: string | null; readonly status: string;
  readonly limits: Limits; readonly createdAt: string | null; readonly updatedAt: string | null; readonly organizationsUsing?: number;
}
/** aiAnalysesUsedThisMonth and aiAnalyses are null while AI analysis usage is not tracked (the pages then say "Not tracked yet"). */
export interface AiLimitRow { readonly organizationId: string; readonly companyName: string; readonly subscriptionStatus: string; readonly planName: string; readonly limits: Limits; readonly aiAnalysesUsedThisMonth: number | null }
export interface UsageRow { readonly organizationId: string; readonly companyName: string; readonly status: string; readonly employees: number; readonly storageBytes: string; readonly recordingsInMonth: number; readonly audioMinutes: number; readonly recordingsWithoutDuration?: number; readonly aiAnalyses: number | null }
export interface AuditRow {
  readonly auditLogId: string; readonly organizationId: string | null; readonly actorType: string; readonly userId: string | null; readonly actorName: string | null;
  readonly action: string; readonly entityType: string | null; readonly entityId: string | null; readonly description: string | null; readonly createdAt: string | null;
}
export interface Overview {
  readonly organizations: { readonly total: number; readonly active: number; readonly inactive: number; readonly suspended: number };
  readonly companyAdminsActive: number; readonly employeesTotal: number; readonly recordings: { readonly total: number; readonly thisMonth: number };
  readonly storageBytes: string; readonly audioMinutesThisMonth: number; readonly recordingsWithoutDurationThisMonth?: number; readonly subscriptionsByStatus: Readonly<Record<string, number>>;
}
/** What POST /api/platform/organizations returns. It never contains a password: the Super Admin typed it, and only its hash is stored. */
export interface CreatedOrganization {
  readonly organizationId: string; readonly organizationCode: string; readonly companyName: string; readonly mustChangePassword: boolean;
  readonly admin: { readonly userId: string; readonly fullName: string; readonly email: string };
}
export interface NewOrganizationInput {
  readonly companyName: string; readonly organizationCode: string; readonly contactPerson: string | null;
  /** password: the permanent password of the first Company Admin, typed by the Super Admin (at least 12 characters). Sent once, never stored by the browser. */
  readonly admin: { readonly fullName: string; readonly email: string; readonly password: string };
}
export interface AssignSubscriptionInput { readonly planId: string; readonly startDate: string; readonly endDate: string | null; readonly status: "trial" | "active" }
export interface UpdateSubscriptionInput { readonly endDate?: string | null; readonly renewalDate?: string | null; readonly status?: "active" | "suspended" | "cancelled" | "expired"; readonly reason: string }
export interface PlatformSettings { readonly editable: boolean; readonly note: string; readonly items: readonly { key: string; label: string; value: string }[] }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function shape<T>(payload: unknown, ok: (r: Record<string, unknown>) => boolean): T {
  if (!isRecord(payload) || !ok(payload)) throw new UnexpectedResponseError();
  return payload as unknown as T;
}
const pagedOf = <T>(payload: unknown): Paged<T> =>
  shape<Paged<T>>(payload, (r) => Array.isArray(r.items) && r.items.every(isRecord) && typeof r.page === "number" && typeof r.pageSize === "number" && typeof r.total === "number");

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") search.set(key, String(value));
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}
const enc = encodeURIComponent;
const get = (path: string): Promise<unknown> => authorizedRequest<unknown>(path);
const send = (path: string, method: "POST" | "PATCH" | "PUT", body: unknown): Promise<unknown> => authorizedRequest<unknown>(path, { method, body });

export interface ListParams { readonly page?: number; readonly pageSize?: number }

export const platformApi = {
  async overview(): Promise<Overview> {
    return shape<Overview>(await get("/api/platform/overview"), (r) => isRecord(r.organizations) && typeof r.employeesTotal === "number" && isRecord(r.recordings));
  },
  async organizations(p: ListParams & { q?: string; status?: string }): Promise<Paged<OrganizationSummary>> {
    return pagedOf(await get(`/api/platform/organizations${query({ ...p })}`));
  },
  async organization(id: string): Promise<OrganizationDetail> {
    return shape<OrganizationDetail>(await get(`/api/platform/organizations/${enc(id)}`), (r) => typeof r.organizationId === "string" && Array.isArray(r.companyAdmins) && isRecord(r.usage));
  },
  async createOrganization(input: NewOrganizationInput): Promise<CreatedOrganization> {
    return shape<CreatedOrganization>(await send("/api/platform/organizations", "POST", input), (r) => typeof r.organizationId === "string" && isRecord(r.admin));
  },
  async assignSubscription(organizationId: string, input: AssignSubscriptionInput): Promise<{ organizationId: string; subscriptionId: string }> {
    return shape(await send(`/api/platform/organizations/${enc(organizationId)}/subscription`, "POST", input), (r) => typeof r.subscriptionId === "string");
  },
  async updateSubscription(organizationId: string, input: UpdateSubscriptionInput): Promise<{ status: string; endDate: string | null }> {
    return shape(await send(`/api/platform/organizations/${enc(organizationId)}/subscription`, "PATCH", input), (r) => typeof r.status === "string");
  },
  async setOrganizationStatus(id: string, status: string, reason: string): Promise<{ status: string; previousStatus: string }> {
    return shape(await send(`/api/platform/organizations/${enc(id)}/status`, "PATCH", { status, reason }), (r) => typeof r.status === "string");
  },
  async companyAdmins(p: ListParams & { q?: string; status?: string; organizationId?: string }): Promise<Paged<CompanyAdminRow>> {
    return pagedOf(await get(`/api/platform/company-admins${query({ ...p })}`));
  },
  async setCompanyAdminStatus(userId: string, status: string, reason: string): Promise<{ status: string }> {
    return shape(await send(`/api/platform/company-admins/${enc(userId)}/status`, "PATCH", { status, reason }), (r) => typeof r.status === "string");
  },
  async plans(): Promise<readonly PlanRow[]> {
    const body = shape<{ items: PlanRow[] }>(await get("/api/platform/subscription-plans"), (r) => Array.isArray(r.items));
    return body.items;
  },
  async createPlan(body: Record<string, unknown>): Promise<PlanRow> {
    return shape<PlanRow>(await send("/api/platform/subscription-plans", "POST", body), (r) => typeof r.planId === "string");
  },
  async updatePlan(planId: string, body: Record<string, unknown>): Promise<PlanRow> {
    return shape<PlanRow>(await send(`/api/platform/subscription-plans/${enc(planId)}`, "PATCH", body), (r) => typeof r.planId === "string");
  },
  async aiLimits(p: ListParams): Promise<Paged<AiLimitRow>> {
    return pagedOf(await get(`/api/platform/ai-limits${query({ ...p })}`));
  },
  async updateLimits(organizationId: string, body: Record<string, unknown>): Promise<{ limits: Limits }> {
    return shape(await send(`/api/platform/organizations/${enc(organizationId)}/subscription/limits`, "PUT", body), (r) => isRecord(r.limits));
  },
  async usage(p: ListParams & { month?: string }): Promise<Paged<UsageRow> & { readonly month: string }> {
    const body = pagedOf<UsageRow>(await get(`/api/platform/usage${query({ ...p })}`));
    return shape(body, (r) => typeof r.month === "string");
  },
  async auditLogs(p: ListParams & { organizationId?: string; action?: string }): Promise<Paged<AuditRow>> {
    return pagedOf(await get(`/api/platform/audit-logs${query({ ...p })}`));
  },
  async settings(): Promise<PlatformSettings> {
    return shape<PlatformSettings>(await get("/api/platform/settings"), (r) => typeof r.editable === "boolean" && Array.isArray(r.items));
  },
};

/** A readable message for a failed platform call; the server's safe text is shown when it is an ApiError. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "Something went wrong. Please try again.";
}

export const formatBytes = (value: string | number | null): string => {
  if (value === null) return "—";
  let n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};
/**
 * Audio minutes with an honest note. Minutes are the measured lengths of the recordings; recordings whose length is unknown (not readable,
 * or uploaded before lengths were recorded) are not included. When no length is known at all there is nothing to show but "Not tracked yet".
 */
export function describeAudioMinutes(minutes: number, withoutLength: number | undefined): string {
  const missing = withoutLength ?? 0;
  if (missing > 0 && minutes === 0) return "Not tracked yet";
  if (missing > 0) return `${minutes} min (+${missing} without length)`;
  return `${minutes} min`;
}

export const formatDate = (value: string | null): string => (value === null ? "—" : new Date(value).toLocaleString());
