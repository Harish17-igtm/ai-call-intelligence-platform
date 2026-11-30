import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/services/api";

const mocks = vi.hoisted(() => ({ session: { value: null as unknown }, replace: vi.fn(), loadCurrentUser: vi.fn(), logout: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: vi.fn() }), usePathname: () => "/dashboard" }));
vi.mock("@/services/auth", () => ({ useSession: () => mocks.session.value, loadCurrentUser: mocks.loadCurrentUser, logout: mocks.logout }));
vi.mock("@/components/layout/sidebar", () => ({ Sidebar: () => <nav aria-label="Main navigation">sidebar</nav> }));
vi.mock("@/components/layout/app-header", () => ({ AppHeader: () => <header>header</header> }));
vi.mock("@/components/layout/theme-provider", () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const NO_PROFILE_YET = { accessToken: "fake-token", expiresAt: 9_999_999_999, user: { userId: "7", organizationId: "org_new", roleCode: "COMPANY_ADMIN", fullName: null, organizationName: null } };
beforeEach(() => {
  mocks.session.value = NO_PROFILE_YET;
  for (const fn of [mocks.replace, mocks.loadCurrentUser, mocks.logout]) fn.mockReset();
});
afterEach(() => cleanup());

const mount = async () => {
  const Layout = (await import("@/app/(app)/layout")).default;
  render(<Layout><p>page content</p></Layout>);
};

describe("the signed-in layout reacts to the server's access answers", () => {
  it("sends an account that still has a temporary password to the change-password page", async () => {
    mocks.loadCurrentUser.mockRejectedValue(new ApiError(403, "PASSWORD_CHANGE_REQUIRED", "You must change your temporary password before you can continue.", undefined));
    await mount();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/change-password"));
  });

  it("shows the server's message and a sign-out button when the organization's subscription is not active, instead of the page", async () => {
    mocks.loadCurrentUser.mockRejectedValue(new ApiError(403, "SUBSCRIPTION_INACTIVE", "Your organization's subscription is not active. Please contact your administrator.", undefined));
    await mount();

    expect((await screen.findByRole("alert")).textContent).toContain("subscription is not active");
    expect(screen.queryByText("page content")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(mocks.logout).toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith("/login");
  });

  it("renders the page normally when the profile loads", async () => {
    mocks.loadCurrentUser.mockResolvedValue({ userId: "7" });
    await mount();

    expect(await screen.findByText("page content")).toBeTruthy();
    expect(mocks.replace).not.toHaveBeenCalledWith("/change-password");
  });

  it("an unrelated failure neither redirects nor blocks", async () => {
    mocks.loadCurrentUser.mockRejectedValue(new Error("network down"));
    await mount();

    expect(await screen.findByText("page content")).toBeTruthy();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("sends a visitor without a session to the login page", async () => {
    mocks.session.value = null;
    await mount();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
    expect(mocks.loadCurrentUser).not.toHaveBeenCalled();
  });
});
