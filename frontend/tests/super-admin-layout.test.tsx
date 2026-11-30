import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: { value: null as unknown }, replace: vi.fn(), pageMounted: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: vi.fn() }) }));
vi.mock("@/services/auth", () => ({ useSession: () => mocks.session.value }));

const sessionFor = (roleCode: string) => ({ accessToken: "fake-token", expiresAt: 9_999_999_999, user: { userId: "7", organizationId: roleCode === "SUPER_ADMIN" ? null : "org_a", roleCode, fullName: "Fake", organizationName: null } });

/** Stands in for any Super Admin page: it records that it was mounted (a mounted page would start loading platform data). */
function Probe() {
  mocks.pageMounted();
  return <p>super admin page content</p>;
}

const mount = async () => {
  const Layout = (await import("@/app/(app)/super-admin/layout")).default;
  return render(<Layout><Probe /></Layout>);
};

beforeEach(() => { mocks.session.value = null; mocks.replace.mockReset(); mocks.pageMounted.mockReset(); });
afterEach(() => cleanup());

describe("the central Super Admin layout guard", () => {
  it("lets an authenticated SUPER_ADMIN reach the page", async () => {
    mocks.session.value = sessionFor("SUPER_ADMIN");
    await mount();

    expect(await screen.findByText("super admin page content")).toBeTruthy();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each(["COMPANY_ADMIN", "MANAGER", "EMPLOYEE"])("denies a %s: the page is never mounted and the user is sent to the dashboard", async (roleCode) => {
    mocks.session.value = sessionFor(roleCode);
    await mount();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/dashboard"));
    expect(screen.queryByText("super admin page content")).toBeNull();
    expect(mocks.pageMounted).not.toHaveBeenCalled();
  });

  it("shows nothing and does not mount the page when nobody is signed in (the signed-in layout handles the /login redirect)", async () => {
    await mount();

    expect(screen.queryByText("super admin page content")).toBeNull();
    expect(mocks.pageMounted).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalledWith("/dashboard");
  });

  it("denies an unknown or unexpected role", async () => {
    mocks.session.value = sessionFor("PLATFORM_AUDITOR");
    await mount();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/dashboard"));
    expect(mocks.pageMounted).not.toHaveBeenCalled();
  });

  it("adds no wrapper element, so the Super Admin theme of the signed-in layout is untouched", async () => {
    mocks.session.value = sessionFor("SUPER_ADMIN");
    const { container } = await mount();

    expect(container.firstElementChild?.tagName).toBe("P");
    expect(container.querySelector("[data-role-theme]")).toBeNull();
  });
});

describe("the layout is in place for the Super Admin pages", () => {
  it("exists in the folder that holds the Super Admin pages (Next.js applies it to every page below that folder)", () => {
    const root = join(process.cwd(), "src", "app", "(app)", "super-admin");
    const pages: string[] = [];
    const walk = (directory: string): void => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name === "page.tsx") pages.push(path);
      }
    };
    walk(root);

    expect(statSync(join(root, "layout.tsx")).isFile()).toBe(true);
    expect(pages.length).toBeGreaterThanOrEqual(7);
  });
});
