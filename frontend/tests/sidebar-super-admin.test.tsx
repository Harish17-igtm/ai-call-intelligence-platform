import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: { value: null as unknown }, pathname: { value: "/dashboard" } }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname.value, useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/services/auth", () => ({ useSession: () => mocks.session.value }));

import { Sidebar } from "@/components/layout/sidebar";

const session = (roleCode: string) => ({ accessToken: "fake-token", expiresAt: 9_999_999_999, user: { userId: "1", organizationId: roleCode === "SUPER_ADMIN" ? null : "org_a", roleCode, fullName: "Fake", organizationName: null } });
const hrefs = () => screen.getAllByRole("link").map((a) => a.getAttribute("href"));

beforeEach(() => { mocks.pathname.value = "/dashboard"; });
afterEach(cleanup);

describe("Super Admin sidebar", () => {
  beforeEach(() => { mocks.session.value = session("SUPER_ADMIN"); });

  it("never links to the mock /organizations page", () => {
    render(<Sidebar open onClose={() => undefined} />);
    expect(hrefs()).not.toContain("/organizations");
  });

  it("points Organization Management at the real Company Accounts page", () => {
    render(<Sidebar open onClose={() => undefined} />);
    expect(screen.getByRole("link", { name: "Organization Management" }).getAttribute("href")).toBe("/super-admin/company-accounts");
  });

  it("has exactly one entry for the Company Accounts page (no duplicate) and no two links share a destination or a name", () => {
    render(<Sidebar open onClose={() => undefined} />);
    expect(screen.queryByRole("link", { name: "Company Accounts" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Organizations" })).toBeNull();
    expect(hrefs().filter((href) => href === "/super-admin/company-accounts")).toHaveLength(1);
    const navigation = Array.from(screen.getByRole("navigation", { name: "Main navigation" }).querySelectorAll("a"));
    const destinations = navigation.map((a) => a.getAttribute("href"));
    expect(new Set(destinations).size).toBe(destinations.length);
    const names = navigation.map((a) => a.textContent);
    expect(new Set(names).size).toBe(names.length);
  });

  it("marks Organization Management as the current page while the Company Accounts page is open", () => {
    mocks.pathname.value = "/super-admin/company-accounts";
    render(<Sidebar open onClose={() => undefined} />);
    expect(screen.getByRole("link", { name: "Organization Management" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Dashboard" }).getAttribute("aria-current")).toBeNull();
  });

  it("keeps every other destination unchanged", () => {
    render(<Sidebar open onClose={() => undefined} />);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const links = Array.from(nav.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["Dashboard", "/dashboard"], ["Organization Management", "/super-admin/company-accounts"],
      ["Subscription Plans", "/super-admin/subscription-plans"], ["Organization Usage", "/super-admin/organization-usage"], ["AI Limits", "/super-admin/ai-limits"],
      ["Analytics", "/super-admin/analytics"], ["Audit Logs", "/super-admin/audit-logs"], ["Platform Settings", "/super-admin/platform-settings"], ["Profile", "/super-admin/profile"],
    ]);
  });

  it("no longer says that platform data is not connected", () => {
    render(<Sidebar open onClose={() => undefined} />);
    expect(screen.queryByText(/not connected/i)).toBeNull();
    expect(screen.queryByText(/interface previews/i)).toBeNull();
    expect(screen.queryByText("Preview notice")).toBeNull();
    expect(screen.getByText("Platform administration")).toBeTruthy();
    expect(screen.getByText("Super Admin access is enforced by the server on every request.")).toBeTruthy();
  });
});

describe("tenant sidebars are unchanged", () => {
  it("a Company Admin still sees the same footer and no Organizations link", () => {
    mocks.session.value = session("COMPANY_ADMIN");
    render(<Sidebar open onClose={() => undefined} />);
    expect(screen.getByText("Preview notice")).toBeTruthy();
    expect(screen.getByText(/The Organizations page uses demo data/)).toBeTruthy();
    expect(hrefs()).not.toContain("/organizations");
    expect(hrefs()).not.toContain("/super-admin/company-accounts");
  });

  it("a Manager still sees the Access scope footer", () => {
    mocks.session.value = session("MANAGER");
    render(<Sidebar open onClose={() => undefined} />);
    expect(screen.getByText("Access scope")).toBeTruthy();
    expect(screen.getByText("Team recordings are limited to your assigned team.")).toBeTruthy();
  });
});
