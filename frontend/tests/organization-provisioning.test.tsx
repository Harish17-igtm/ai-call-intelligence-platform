import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { value: null as unknown },
  replace: vi.fn(),
  api: {
    organizations: vi.fn(), companyAdmins: vi.fn(), organization: vi.fn(), createOrganization: vi.fn(), assignSubscription: vi.fn(), updateSubscription: vi.fn(),
    plans: vi.fn(), setOrganizationStatus: vi.fn(), setCompanyAdminStatus: vi.fn(),
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: vi.fn() }) }));
vi.mock("@/services/auth", () => ({ useSession: () => mocks.session.value, logout: vi.fn(), roleLabel: (code: string) => code }));
vi.mock("@/services/platform", async (original) => ({ ...(await original<typeof import("@/services/platform")>()), platformApi: mocks.api }));

const SUPER = { accessToken: "fake-token", expiresAt: 9_999_999_999, user: { userId: "1", organizationId: null, roleCode: "SUPER_ADMIN", fullName: "Fake Admin", organizationName: null } };
const LIMITS = { maxEmployees: 5, monthlyAudioMinutes: null, storageLimitBytes: null, monthlyAiAnalyses: 10, monthlyReports: null, retentionDays: 30 };
const paged = (items: unknown[]) => ({ items, page: 1, pageSize: 20, total: items.length });
const ORG_ROW = { organizationId: "org_a", companyName: "Fake Co", organizationCode: "FAKE", contactPerson: null, email: null, phone: null, status: "active", createdAt: null, updatedAt: null, subscriptionStatus: null, planName: null, planCode: null, employeeCount: 3 };
const DETAIL_NO_SUB = { ...ORG_ROW, companyAdmins: [], subscription: null, usage: { recordings: 0, storageBytes: "0" } };
const DETAIL_SUB = { ...DETAIL_NO_SUB, subscription: { subscriptionId: "9", status: "active", startDate: "2026-12-01", endDate: "2027-11-30", renewalDate: null, plan: { planId: "5", planCode: "PRO", planName: "Pro" }, limits: LIMITS } };
const PLAN = { planId: "5", planCode: "PRO", planName: "Pro plan", description: null, status: "active", limits: LIMITS, createdAt: null, updatedAt: null, organizationsUsing: 0 };
const CREATED = { organizationId: "org_new", organizationCode: "NEW-CO", companyName: "New Co", mustChangePassword: false, admin: { userId: "7", fullName: "Ada Admin", email: "ada@example.test" } };
const TYPED_PASSWORD = "Typed-By-Admin-9!xq";
const utcToday = (): string => new Date().toISOString().slice(0, 10);

beforeEach(() => {
  mocks.session.value = SUPER;
  for (const fn of [mocks.replace, ...Object.values(mocks.api)]) fn.mockReset();
  mocks.api.organizations.mockResolvedValue(paged([ORG_ROW]));
  mocks.api.companyAdmins.mockResolvedValue(paged([]));
  mocks.api.plans.mockResolvedValue([PLAN]);
  window.localStorage.clear(); window.sessionStorage.clear();
});
afterEach(() => cleanup());

const mount = async () => { const Page = (await import("@/app/(app)/super-admin/company-accounts/page")).default; render(<Page />); await screen.findByText("Fake Co"); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fillValidOrganization = () => {
  type("Company name", "  New Co  "); type("Organization code", "NEW-CO"); type("Administrator full name", "Ada Admin"); type("Administrator email", " ada@example.test ");
  type("Administrator password", TYPED_PASSWORD); type("Confirm administrator password", TYPED_PASSWORD);
};

describe("creating an organization with its first Company Admin", () => {
  it("validates every field before anything is sent", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New organization" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create organization" }));

    expect(await screen.findByText(/Enter the company name/)).toBeTruthy();
    expect(screen.getByText(/Use 3–50 letters, numbers/)).toBeTruthy();
    expect(screen.getByText(/Enter the administrator's full name/)).toBeTruthy();
    expect(screen.getByText(/Enter a valid email address/)).toBeTruthy();
    expect(mocks.api.createOrganization).not.toHaveBeenCalled();
    type("Organization code", "ab"); type("Administrator email", "not-an-email");
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));
    expect(await screen.findAllByText(/Use 3–50 letters|Enter a valid email/)).not.toHaveLength(0);
    expect(mocks.api.createOrganization).not.toHaveBeenCalled();
  });

  it("refuses a missing, short or mismatching password locally and sends nothing", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New organization" }));
    await screen.findByRole("button", { name: "Create organization" });
    fillValidOrganization();
    type("Administrator password", "Short-pw-1!"); type("Confirm administrator password", "Short-pw-1!");
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));
    expect(await screen.findByText(/Use at least 12 characters/)).toBeTruthy();

    type("Administrator password", TYPED_PASSWORD); type("Confirm administrator password", TYPED_PASSWORD + "x");
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));
    expect(await screen.findByText(/The two passwords do not match/)).toBeTruthy();
    expect(mocks.api.createOrganization).not.toHaveBeenCalled();
  });

  it("sends the trimmed text fields and the password exactly as typed, then confirms WITHOUT showing any password", async () => {
    mocks.api.createOrganization.mockResolvedValue(CREATED);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New organization" }));
    await screen.findByRole("button", { name: "Create organization" });
    fillValidOrganization();
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));

    await waitFor(() => expect(mocks.api.createOrganization).toHaveBeenCalledWith({ companyName: "New Co", organizationCode: "NEW-CO", contactPerson: null, admin: { fullName: "Ada Admin", email: "ada@example.test", password: TYPED_PASSWORD } }));
    expect(await screen.findByText("Organization created")).toBeTruthy();
    expect(screen.getByText(/using the password you entered/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(TYPED_PASSWORD);   // not shown anywhere on the page after sending
    await waitFor(() => expect(mocks.api.organizations).toHaveBeenCalledTimes(2));   // the list was reloaded
  });

  it("the confirmation closes with Done and the password is nowhere on the page", async () => {
    mocks.api.createOrganization.mockResolvedValue(CREATED);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New organization" }));
    await screen.findByRole("button", { name: "Create organization" });
    fillValidOrganization();
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));
    await screen.findByText("Organization created");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => expect(screen.queryByText("Organization created")).toBeNull());
    expect(document.body.textContent).not.toContain(TYPED_PASSWORD);
  });

  it("never writes the password to browser storage or the address bar", async () => {
    mocks.api.createOrganization.mockResolvedValue(CREATED);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New organization" }));
    await screen.findByRole("button", { name: "Create organization" });
    fillValidOrganization();
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));
    await screen.findByText("Organization created");

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain(TYPED_PASSWORD);
  });

  it("shows the server's message when the code already exists and keeps the form open", async () => {
    mocks.api.createOrganization.mockRejectedValue(new Error("An organization with that code already exists."));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "New organization" }));
    await screen.findByRole("button", { name: "Create organization" });
    fillValidOrganization();
    fireEvent.click(screen.getByRole("button", { name: "Create organization" }));

    expect((await screen.findByText(/already exists/)).textContent).toContain("already exists");
    expect(screen.queryByText("Organization created")).toBeNull();
    expect(screen.getByRole("button", { name: "Create organization" })).toBeTruthy();
  });
});

describe("assigning, renewing and cancelling a subscription", () => {
  const openDetail = async (detail: unknown) => {
    mocks.api.organization.mockResolvedValue(detail);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    await screen.findByText("Subscription");
  };

  it("an organization without a plan can be created and used: the detail says so and offers Assign plan", async () => {
    await openDetail(DETAIL_NO_SUB);
    expect(screen.getByText(/No current subscription/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Assign plan" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel subscription" })).toBeNull();
  });

  it("assigns the chosen active plan with the chosen dates", async () => {
    mocks.api.assignSubscription.mockResolvedValue({ organizationId: "org_a", subscriptionId: "9" });
    await openDetail(DETAIL_NO_SUB);
    fireEvent.click(screen.getByRole("button", { name: "Assign plan" }));
    expect(await screen.findByText("Assign a plan to Fake Co")).toBeTruthy();
    await screen.findByRole("option", { name: "Pro plan (PRO)" });
    type("End date (optional)", "2099-01-31");
    fireEvent.click(screen.getByRole("button", { name: "Assign plan" }));

    await waitFor(() => expect(mocks.api.assignSubscription).toHaveBeenCalledWith("org_a", { planId: "5", startDate: utcToday(), endDate: "2099-01-31", status: "active" }));
    expect(await screen.findByText(/A plan was assigned to Fake Co/)).toBeTruthy();
    await waitFor(() => expect(mocks.api.organization).toHaveBeenCalledTimes(2));   // the detail was reopened and reloaded
  });

  it("refuses an end date before the start date and sends nothing", async () => {
    await openDetail(DETAIL_NO_SUB);
    fireEvent.click(screen.getByRole("button", { name: "Assign plan" }));
    await screen.findByRole("option", { name: "Pro plan (PRO)" });
    type("End date (optional)", "2020-01-01");
    fireEvent.click(screen.getByRole("button", { name: "Assign plan" }));

    expect(await screen.findByText(/end date must be on or after the start date/)).toBeTruthy();
    expect(mocks.api.assignSubscription).not.toHaveBeenCalled();
  });

  it("says so when there is no active plan and does not allow assigning", async () => {
    mocks.api.plans.mockResolvedValue([{ ...PLAN, status: "retired" }]);
    await openDetail(DETAIL_NO_SUB);
    fireEvent.click(screen.getByRole("button", { name: "Assign plan" }));

    expect(await screen.findByText(/no active plan to assign/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Assign plan" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the subscription dates and renews with a required reason", async () => {
    mocks.api.updateSubscription.mockResolvedValue({ status: "active", endDate: "2028-01-31" });
    await openDetail(DETAIL_SUB);
    expect(screen.getByText(/Starts 2026-12-01 · ends 2027-11-30/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Renew / change end date" }));
    expect(await screen.findByText("Renew the subscription of Fake Co")).toBeTruthy();
    expect((screen.getByLabelText("New end date") as HTMLInputElement).value).toBe("2027-11-30");
    type("New end date", "2028-01-31");
    fireEvent.click(screen.getByRole("button", { name: "Save renewal" }));
    expect(await screen.findByText(/Please enter a reason/)).toBeTruthy();
    expect(mocks.api.updateSubscription).not.toHaveBeenCalled();
    type("Reason (required)", "Renewed for another year");
    fireEvent.click(screen.getByRole("button", { name: "Save renewal" }));

    await waitFor(() => expect(mocks.api.updateSubscription).toHaveBeenCalledWith("org_a", { endDate: "2028-01-31", reason: "Renewed for another year" }));
  });

  it("cancels only after a reason is given", async () => {
    mocks.api.updateSubscription.mockResolvedValue({ status: "cancelled", endDate: "2027-11-30" });
    await openDetail(DETAIL_SUB);
    fireEvent.click(screen.getByRole("button", { name: "Cancel subscription" }));
    expect(await screen.findByText("Cancel the subscription of Fake Co?")).toBeTruthy();
    const confirm = () => screen.getAllByRole("button", { name: "Cancel subscription" }).at(-1) as HTMLElement;
    fireEvent.click(confirm());
    expect(await screen.findByText(/Please enter a reason/)).toBeTruthy();
    expect(mocks.api.updateSubscription).not.toHaveBeenCalled();
    type("Reason (required)", "Contract ended");
    fireEvent.click(confirm());

    await waitFor(() => expect(mocks.api.updateSubscription).toHaveBeenCalledWith("org_a", { status: "cancelled", reason: "Contract ended" }));
  });

  it("a server refusal is shown inside the dialog and the dialog stays open", async () => {
    mocks.api.updateSubscription.mockRejectedValue(new Error("That change is not allowed for this subscription."));
    await openDetail(DETAIL_SUB);
    fireEvent.click(screen.getByRole("button", { name: "Renew / change end date" }));
    await screen.findByText("Renew the subscription of Fake Co");
    type("Reason (required)", "try");
    fireEvent.click(screen.getByRole("button", { name: "Save renewal" }));

    expect((await screen.findByRole("alert")).textContent).toContain("not allowed");
    expect(screen.getByText("Renew the subscription of Fake Co")).toBeTruthy();
  });
});
