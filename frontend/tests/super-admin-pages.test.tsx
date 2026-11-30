import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { value: null as unknown },
  replace: vi.fn(),
  api: {
    overview: vi.fn(), organizations: vi.fn(), organization: vi.fn(), setOrganizationStatus: vi.fn(), companyAdmins: vi.fn(), setCompanyAdminStatus: vi.fn(),
    plans: vi.fn(), createPlan: vi.fn(), updatePlan: vi.fn(), aiLimits: vi.fn(), updateLimits: vi.fn(), usage: vi.fn(), auditLogs: vi.fn(), settings: vi.fn(),
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: vi.fn() }) }));
vi.mock("@/services/auth", () => ({ useSession: () => mocks.session.value, logout: vi.fn(), roleLabel: (code: string) => code }));
vi.mock("@/services/platform", async (original) => ({ ...(await original<typeof import("@/services/platform")>()), platformApi: mocks.api }));

const SUPER = { accessToken: "fake-token", expiresAt: 9_999_999_999, user: { userId: "1", organizationId: null, roleCode: "SUPER_ADMIN", fullName: "Fake Admin", organizationName: null } };
const TENANT = { ...SUPER, user: { ...SUPER.user, organizationId: "org_a", roleCode: "COMPANY_ADMIN" } };
const LIMITS = { maxEmployees: 5, monthlyAudioMinutes: null, storageLimitBytes: null, monthlyAiAnalyses: 10, monthlyReports: null, retentionDays: 30 };
const paged = (items: unknown[], extra: Record<string, unknown> = {}) => ({ items, page: 1, pageSize: 25, total: items.length, ...extra });
const ORG = { organizationId: "org_a", companyName: "Fake Co", organizationCode: "FAKE", contactPerson: null, email: null, phone: null, status: "active", createdAt: null, updatedAt: null, subscriptionStatus: "active", planName: "Pro", planCode: "PRO", employeeCount: 3 };

interface PageSpec {
  readonly name: string; readonly load: () => Promise<{ default: ComponentType }>; readonly api: keyof typeof mocks.api;
  readonly data: unknown; readonly dataText: string | RegExp; readonly loadingText: RegExp; readonly empty?: unknown; readonly emptyText?: RegExp;
}
const PAGES: PageSpec[] = [
  { name: "analytics", load: () => import("@/app/(app)/super-admin/analytics/page"), api: "overview", loadingText: /Loading platform overview/, dataText: "Active company admins",
    data: { organizations: { total: 4, active: 3, inactive: 0, suspended: 1 }, companyAdminsActive: 3, employeesTotal: 10, recordings: { total: 13, thisMonth: 2 }, storageBytes: "2048", audioMinutesThisMonth: 2, subscriptionsByStatus: { active: 2 } } },
  { name: "company-accounts", load: () => import("@/app/(app)/super-admin/company-accounts/page"), api: "organizations", loadingText: /Loading accounts/, dataText: "Fake Co",
    data: paged([ORG], { pageSize: 20 }), empty: paged([], { pageSize: 20 }), emptyText: /No organizations/ },
  { name: "subscription-plans", load: () => import("@/app/(app)/super-admin/subscription-plans/page"), api: "plans", loadingText: /Loading plans/, dataText: "Pro plan",
    data: [{ planId: "1", planCode: "PRO", planName: "Pro plan", description: null, status: "active", limits: LIMITS, createdAt: null, updatedAt: null, organizationsUsing: 1 }], empty: [], emptyText: /No plans yet/ },
  { name: "organization-usage", load: () => import("@/app/(app)/super-admin/organization-usage/page"), api: "usage", loadingText: /Loading usage/, dataText: "Fake Co",
    data: paged([{ organizationId: "org_a", companyName: "Fake Co", status: "active", employees: 3, storageBytes: "1024", recordingsInMonth: 2, audioMinutes: 5, aiAnalyses: 1 }], { month: "2026-01" }),
    empty: paged([], { month: "2026-01" }), emptyText: /No organizations/ },
  { name: "ai-limits", load: () => import("@/app/(app)/super-admin/ai-limits/page"), api: "aiLimits", loadingText: /Loading limits/, dataText: "Fake Co",
    data: paged([{ organizationId: "org_a", companyName: "Fake Co", subscriptionStatus: "active", planName: "Pro", limits: LIMITS, aiAnalysesUsedThisMonth: 4 }], { pageSize: 20 }), empty: paged([], { pageSize: 20 }), emptyText: /No current subscriptions/ },
  { name: "audit-logs", load: () => import("@/app/(app)/super-admin/audit-logs/page"), api: "auditLogs", loadingText: /Loading audit logs/, dataText: "platform.organization.status_changed",
    data: paged([{ auditLogId: "1", organizationId: "org_a", actorType: "user", userId: "1", actorName: "Fake Admin", action: "platform.organization.status_changed", entityType: "organization", entityId: "org_a", description: "reason", createdAt: null }]),
    empty: paged([]), emptyText: /No audit entries/ },
  { name: "platform-settings", load: () => import("@/app/(app)/super-admin/platform-settings/page"), api: "settings", loadingText: /Loading platform settings/, dataText: "Fixed label",
    data: { editable: false, note: "Fixed note", items: [{ key: "k", label: "Fixed label", value: "Fixed value" }] } },
];

beforeEach(() => {
  mocks.session.value = SUPER;
  for (const fn of [mocks.replace, ...Object.values(mocks.api)]) fn.mockReset();
});
afterEach(() => cleanup());

describe.each(PAGES)("Super Admin page: $name", (spec) => {
  const mount = async () => { const Page = (await spec.load()).default; return render(<Page />); };

  it("shows a loading state while the request is pending", async () => {
    mocks.api[spec.api].mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(await screen.findByText(spec.loadingText)).toBeTruthy();
  });

  it("shows the server's safe error message and retries on request", async () => {
    mocks.api[spec.api].mockRejectedValueOnce(new Error("The server could not be reached.")).mockResolvedValue(spec.data);
    await mount();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The server could not be reached.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(spec.dataText)).toBeTruthy();
    expect(mocks.api[spec.api]).toHaveBeenCalledTimes(2);
  });

  it("shows the data", async () => {
    mocks.api[spec.api].mockResolvedValue(spec.data);
    await mount();
    expect(await screen.findByText(spec.dataText)).toBeTruthy();
  });

  if (spec.empty !== undefined) {
    it("shows an empty state when there is nothing to list", async () => {
      mocks.api[spec.api].mockResolvedValue(spec.empty);
      await mount();
      expect(await screen.findByText(spec.emptyText as RegExp)).toBeTruthy();
    });
  }

  it("never calls the platform API for a signed-in non-Super-Admin and sends them to their own dashboard", async () => {
    mocks.session.value = TENANT;
    mocks.api[spec.api].mockResolvedValue(spec.data);
    await mount();
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/dashboard"));
    expect(mocks.api[spec.api]).not.toHaveBeenCalled();
  });
});

describe("sensitive actions", () => {
  it("suspending an organization needs a reason; nothing is sent without one, and the call carries exactly the confirmed values", async () => {
    mocks.api.organizations.mockResolvedValue(paged([ORG], { pageSize: 20 }));
    mocks.api.setOrganizationStatus.mockResolvedValue({ status: "suspended", previousStatus: "active" });
    const Page = (await import("@/app/(app)/super-admin/company-accounts/page")).default;
    render(<Page />);
    await screen.findByText("Fake Co");
    fireEvent.click(screen.getByRole("button", { name: "Suspend" }));
    expect(await screen.findByText("Suspend Fake Co?")).toBeTruthy();
    const confirmButtons = screen.getAllByRole("button", { name: "Suspend" });
    fireEvent.click(confirmButtons[confirmButtons.length - 1] as HTMLElement);
    expect((await screen.findByText(/Please enter a reason/)).textContent).toContain("audit log");
    expect(mocks.api.setOrganizationStatus).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: "Unpaid invoice" } });
    const again = screen.getAllByRole("button", { name: "Suspend" });
    fireEvent.click(again[again.length - 1] as HTMLElement);
    await waitFor(() => expect(mocks.api.setOrganizationStatus).toHaveBeenCalledWith("org_a", "suspended", "Unpaid invoice"));
    expect(await screen.findByText(/recorded in the audit log/i)).toBeTruthy();
  });

  it("a failed change keeps the dialog open and shows the server's message", async () => {
    mocks.api.organizations.mockResolvedValue(paged([ORG], { pageSize: 20 }));
    mocks.api.setOrganizationStatus.mockRejectedValue(new Error("The organization already has that status."));
    const Page = (await import("@/app/(app)/super-admin/company-accounts/page")).default;
    render(<Page />);
    await screen.findByText("Fake Co");
    fireEvent.click(screen.getByRole("button", { name: "Suspend" }));
    await screen.findByText("Suspend Fake Co?");
    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: "x" } });
    const buttons = screen.getAllByRole("button", { name: "Suspend" });
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
    expect((await screen.findByText("The organization already has that status.")).getAttribute("role")).toBe("alert");
    expect(screen.getByText("Suspend Fake Co?")).toBeTruthy();
  });

  it("creating a plan validates the form first, then sends exactly the entered values", async () => {
    mocks.api.plans.mockResolvedValue([]);
    mocks.api.createPlan.mockResolvedValue({ planId: "9" });
    const Page = (await import("@/app/(app)/super-admin/subscription-plans/page")).default;
    render(<Page />);
    await screen.findByText(/No plans yet/);
    fireEvent.click(screen.getByRole("button", { name: "New plan" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create plan" }));
    expect(await screen.findByText(/Use 1–50 letters/)).toBeTruthy();
    expect(mocks.api.createPlan).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Plan code"), { target: { value: "PRO" } });
    fireEvent.change(screen.getByLabelText("Plan name"), { target: { value: "Pro plan" } });
    fireEvent.change(screen.getByLabelText("Employees"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
    await waitFor(() => expect(mocks.api.createPlan).toHaveBeenCalledWith({
      planCode: "PRO", planName: "Pro plan", description: null, status: "active",
      maxEmployees: 50, monthlyAudioMinutes: null, storageLimitBytes: null, monthlyAiAnalyses: null, monthlyReports: null, retentionDays: null,
    }));
  });

  it("changing AI limits needs a valid limit and a reason", async () => {
    mocks.api.aiLimits.mockResolvedValue(paged([{ organizationId: "org_a", companyName: "Fake Co", subscriptionStatus: "active", planName: "Pro", limits: LIMITS, aiAnalysesUsedThisMonth: 4 }], { pageSize: 20 }));
    mocks.api.updateLimits.mockResolvedValue({ limits: LIMITS });
    const Page = (await import("@/app/(app)/super-admin/ai-limits/page")).default;
    render(<Page />);
    await screen.findByText("Fake Co");
    fireEvent.click(screen.getByRole("button", { name: "Edit limits" }));
    fireEvent.change(await screen.findByLabelText("AI analyses per month"), { target: { value: "-4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    expect(await screen.findAllByText(/whole number/)).not.toHaveLength(0);
    expect(mocks.api.updateLimits).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("AI analyses per month"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    expect(await screen.findByText(/Please enter a reason/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: "Upgrade" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await waitFor(() => expect(mocks.api.updateLimits).toHaveBeenCalledWith("org_a", expect.objectContaining({ monthlyAiAnalyses: 20, maxEmployees: 5, reason: "Upgrade" })));
  });
});

describe("usage that is not tracked is never shown as zero", () => {
  beforeEach(() => { mocks.session.value = SUPER; });

  it("Organization Usage shows audio minutes and says AI analyses are not tracked yet", async () => {
    mocks.api.usage.mockResolvedValue(paged([{ organizationId: "org_a", companyName: "Fake Co", status: "active", employees: 3, storageBytes: "1024", recordingsInMonth: 2, audioMinutes: 5, aiAnalyses: null }], { month: "2026-02" }));
    const Page = (await import("@/app/(app)/super-admin/organization-usage/page")).default;
    render(<Page />);
    await screen.findByText("Fake Co");
    expect(screen.getByText("Not tracked yet")).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("AI Limits shows 'Not tracked yet' next to the limit instead of a used count", async () => {
    mocks.api.aiLimits.mockResolvedValue(paged([{ organizationId: "org_a", companyName: "Fake Co", subscriptionStatus: "active", planName: "Pro", limits: LIMITS, aiAnalysesUsedThisMonth: null }], { pageSize: 20 }));
    const Page = (await import("@/app/(app)/super-admin/ai-limits/page")).default;
    render(<Page />);
    await screen.findByText("Fake Co");
    expect(screen.getByText(/Not tracked yet \/ 10/)).toBeTruthy();
  });
});

describe("audio minutes are never shown as a measured zero when lengths are unknown", () => {
  beforeEach(() => { mocks.session.value = SUPER; });

  it.each([
    [0, 0, "0 min"], [0, undefined, "0 min"], [12, 0, "12 min"], [0, 3, "Not tracked yet"], [5, 2, "5 min (+2 without length)"],
  ])("describeAudioMinutes(%s minutes, %s without length) = %s", async (minutes, missing, expected) => {
    const { describeAudioMinutes } = await import("@/services/platform");
    expect(describeAudioMinutes(minutes, missing)).toBe(expected);
  });

  it("Organization Usage says Not tracked yet for audio when no recording has a known length, and notes partial data", async () => {
    mocks.api.usage.mockResolvedValue(paged([
      { organizationId: "org_a", companyName: "Fake Co", status: "active", employees: 3, storageBytes: "1024", recordingsInMonth: 3, audioMinutes: 0, recordingsWithoutDuration: 3, aiAnalyses: null },
      { organizationId: "org_b", companyName: "Other Co", status: "active", employees: 1, storageBytes: "10", recordingsInMonth: 4, audioMinutes: 5, recordingsWithoutDuration: 2, aiAnalyses: null },
    ], { month: "2026-02" }));
    const Page = (await import("@/app/(app)/super-admin/organization-usage/page")).default;
    render(<Page />);
    await screen.findByText("Fake Co");
    expect(screen.getAllByText("Not tracked yet")).toHaveLength(3); // audio of Fake Co, AI analyses of both
    expect(screen.getByText("5 min (+2 without length)")).toBeTruthy();
  });

  it("Platform Analytics says Not tracked yet for audio when no length is known, and shows minutes otherwise", async () => {
    const base = { organizations: { total: 1, active: 1, inactive: 0, suspended: 0 }, companyAdminsActive: 1, employeesTotal: 1, recordings: { total: 4, thisMonth: 4 }, storageBytes: "10", subscriptionsByStatus: {} };
    const Page = (await import("@/app/(app)/super-admin/analytics/page")).default;
    mocks.api.overview.mockResolvedValue({ ...base, audioMinutesThisMonth: 0, recordingsWithoutDurationThisMonth: 4 });
    const first = render(<Page />);
    await screen.findByText("Active company admins");
    expect(screen.getByText("Not tracked yet")).toBeTruthy();
    first.unmount();
    mocks.api.overview.mockResolvedValue({ ...base, audioMinutesThisMonth: 42, recordingsWithoutDurationThisMonth: 0 });
    render(<Page />);
    expect(await screen.findByText("42 min")).toBeTruthy();
  });
});

describe("Super Admin landing dashboard (/dashboard)", () => {
  const OVERVIEW = { organizations: { total: 4, active: 3, inactive: 0, suspended: 1 }, companyAdminsActive: 3, employeesTotal: 10, recordings: { total: 13, thisMonth: 2 }, storageBytes: "2048", audioMinutesThisMonth: 2, subscriptionsByStatus: { active: 2 } };
  const load = async () => (await import("@/app/(app)/dashboard/page")).default;

  it("shows live platform numbers and the latest audit events", async () => {
    mocks.api.overview.mockResolvedValue(OVERVIEW);
    mocks.api.auditLogs.mockResolvedValue(paged([{ auditLogId: "1", organizationId: null, actorType: "user", userId: "1", actorName: "Fake Admin", action: "platform.subscription_plan.created", entityType: "subscription_plan", entityId: "1", description: "x", createdAt: null }]));
    const Page = await load();
    render(<Page />);
    expect(await screen.findByText("Total organizations")).toBeTruthy();
    expect(await screen.findByText("platform.subscription_plan.created")).toBeTruthy();
    expect(screen.queryByText(/not connected|not implemented/i)).toBeNull();
  });

  it("reports a failed overview with a retry, and an empty activity list honestly", async () => {
    mocks.api.overview.mockRejectedValueOnce(new Error("The server could not be reached.")).mockResolvedValue(OVERVIEW);
    mocks.api.auditLogs.mockResolvedValue(paged([]));
    const Page = await load();
    render(<Page />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The server could not be reached.");
    expect(await screen.findByText("No audit events yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Total organizations")).toBeTruthy();
  });
});
