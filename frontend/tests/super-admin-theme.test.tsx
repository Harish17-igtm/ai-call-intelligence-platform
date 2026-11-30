import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: { value: null as unknown } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/services/auth", () => ({
  logout: vi.fn(),
  roleLabel: (roleCode: string) => roleCode,
  useSession: () => mocks.session.value,
}));

import { AppHeader } from "@/components/layout/app-header";
import { ThemeProvider } from "@/components/layout/theme-provider";

const sessionFor = (roleCode: string) => ({
  accessToken: "fake-token",
  expiresAt: 9_999_999_999,
  user: {
    userId: "1",
    organizationId: roleCode === "SUPER_ADMIN" ? null : "org_a",
    roleCode,
    fullName: "Admin",
    organizationName: null,
  },
});

function useSystemPreference(mode: "light" | "dark") {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: mode === "light" })));
}

function adminTree(page = "Dashboard") {
  return (
    <ThemeProvider roleCode="SUPER_ADMIN">
      <AppHeader onMenu={() => undefined} />
      <main>{page}</main>
    </ThemeProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.dataset.themeMode = "dark";
  delete document.documentElement.dataset.superAdminThemeMode;
  mocks.session.value = sessionFor("SUPER_ADMIN");
  useSystemPreference("dark");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Super Admin theme preference", () => {
  it("switches from dark to light and back without changing the tenant theme preference", async () => {
    window.localStorage.setItem("ai-call-theme-mode", "light");
    render(adminTree());

    const lightButton = await screen.findByRole("button", { name: "Light mode" });
    expect(lightButton.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(lightButton);
    expect(lightButton.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.superAdminThemeMode).toBe("light");
    expect(window.localStorage.getItem("ai-call-super-admin-theme-mode")).toBe("light");
    expect(document.documentElement.dataset.themeMode).toBe("dark");
    expect(window.localStorage.getItem("ai-call-theme-mode")).toBe("light");

    const darkButton = screen.getByRole("button", { name: "Dark mode" });
    fireEvent.click(darkButton);
    expect(darkButton.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.superAdminThemeMode).toBe("dark");
    expect(window.localStorage.getItem("ai-call-super-admin-theme-mode")).toBe("dark");
    expect(window.localStorage.getItem("ai-call-theme-mode")).toBe("light");
  });

  it("keeps the selection while navigating and restores it after remount", async () => {
    const view = render(adminTree());
    fireEvent.click(await screen.findByRole("button", { name: "Light mode" }));
    expect(document.documentElement.dataset.superAdminThemeMode).toBe("light");

    view.rerender(adminTree("Subscription Plans"));
    expect(screen.getByText("Subscription Plans")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Light mode" }).getAttribute("aria-pressed")).toBe("true");

    view.unmount();
    render(adminTree());
    expect((await screen.findByRole("button", { name: "Light mode" })).getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.superAdminThemeMode).toBe("light");
  });

  it.each(["light", "dark"] as const)("uses the %s system preference when no Super Admin preference is saved", async (mode) => {
    useSystemPreference(mode);
    render(adminTree());

    await screen.findByRole("group", { name: "Color theme" });
    const selectedButton = screen.getByRole("button", { name: mode === "light" ? "Light mode" : "Dark mode" });
    expect(selectedButton.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.superAdminThemeMode).toBe(mode);
    expect(window.localStorage.getItem("ai-call-super-admin-theme-mode")).toBeNull();
  });

  it("hydrates without React console or recoverable errors", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(adminTree());
    document.body.appendChild(container);
    const onRecoverableError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let root: ReturnType<typeof hydrateRoot> | null = null;

    try {
      await act(async () => {
        root = hydrateRoot(container, adminTree(), { onRecoverableError });
      });

      expect(await screen.findByRole("group", { name: "Color theme" })).toBeTruthy();
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      await act(async () => { root?.unmount(); });
      container.remove();
      consoleError.mockRestore();
    }
  });

  it("does not expose the Super Admin selector or change tenant theme state for tenant users", async () => {
    window.localStorage.setItem("ai-call-theme-mode", "light");
    render(adminTree());
    fireEvent.click(await screen.findByRole("button", { name: "Light mode" }));
    cleanup();

    mocks.session.value = sessionFor("COMPANY_ADMIN");
    render(
      <ThemeProvider roleCode="COMPANY_ADMIN">
        <AppHeader onMenu={() => undefined} />
      </ThemeProvider>,
    );

    expect(await screen.findByRole("button", { name: "Switch to dark mode" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Color theme" })).toBeNull();
    expect(document.documentElement.dataset.themeMode).toBe("light");
    expect(document.documentElement.dataset.superAdminThemeMode).toBe("light");
  });
});
