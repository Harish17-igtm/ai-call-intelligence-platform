import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/services/api";

const mocks = vi.hoisted(() => ({ session: { value: null as unknown }, replace: vi.fn(), changePassword: vi.fn(), logout: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace, push: vi.fn() }) }));
vi.mock("@/services/auth", () => ({ useSession: () => mocks.session.value, changePassword: mocks.changePassword, logout: mocks.logout }));

const SESSION = { accessToken: "fake-token", expiresAt: 9_999_999_999, user: { userId: "7", organizationId: "org_new", roleCode: "COMPANY_ADMIN", fullName: null, organizationName: null } };
const TEMP = "Tmp-Pass-Example-9!xq";
const NEW = "A-Brand-New-Passw0rd";

beforeEach(() => {
  mocks.session.value = SESSION;
  for (const fn of [mocks.replace, mocks.changePassword, mocks.logout]) fn.mockReset();
});
afterEach(() => cleanup());

const mount = async () => { const Page = (await import("@/app/change-password/page")).default; render(<Page />); };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Save new password" }));

describe("the first-sign-in password page", () => {
  it("sends a visitor without a session to the login page and shows no form", async () => {
    mocks.session.value = null;
    await mount();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
    expect(screen.queryByRole("button", { name: "Save new password" })).toBeNull();
  });

  it("explains what is happening and offers sign out", async () => {
    await mount();
    expect(screen.getByRole("heading", { name: "Choose your own password" })).toBeTruthy();
    expect(screen.getByText(/at least 12 characters/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(mocks.logout).toHaveBeenCalled();
    expect(mocks.replace).toHaveBeenCalledWith("/login");
  });

  it.each([
    ["nothing entered", "", "", "", /Enter the temporary password/],
    ["a new password shorter than 12 characters", TEMP, "Short1!pass", "Short1!pass", /at least 12 characters/],
    ["a new password equal to the temporary one", TEMP, TEMP, TEMP, /different from the temporary one/],
    ["two new passwords that differ", TEMP, NEW, `${NEW}x`, /do not match/],
  ])("refuses %s and sends nothing", async (_label, current, next, confirm, message) => {
    await mount();
    type("Temporary password", current); type("New password", next); type("Confirm new password", confirm);
    submit();

    expect((await screen.findAllByRole("alert")).map((a) => a.textContent).join(" ")).toMatch(message);
    expect(mocks.changePassword).not.toHaveBeenCalled();
  });

  it("changes the password and continues to the dashboard", async () => {
    mocks.changePassword.mockResolvedValue(undefined);
    await mount();
    type("Temporary password", TEMP); type("New password", NEW); type("Confirm new password", NEW);
    submit();

    await waitFor(() => expect(mocks.changePassword).toHaveBeenCalledWith(TEMP, NEW));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/dashboard"));
  });

  it("a wrong temporary password is explained in words and the page stays", async () => {
    mocks.changePassword.mockRejectedValue(new ApiError(403, "INVALID_CURRENT_PASSWORD", "The current password is not correct.", undefined));
    await mount();
    type("Temporary password", TEMP); type("New password", NEW); type("Confirm new password", NEW);
    submit();

    expect((await screen.findByText("The temporary password is not correct.")).tagName).toBe("P");
    expect(mocks.replace).not.toHaveBeenCalledWith("/dashboard");
  });

  it("shows the server's message for a refused new password and a generic one for network failure", async () => {
    mocks.changePassword.mockRejectedValueOnce(new ApiError(422, "UNPROCESSABLE_ENTITY", "The new password must be different from your current password.", undefined));
    await mount();
    type("Temporary password", TEMP); type("New password", NEW); type("Confirm new password", NEW);
    submit();
    expect(await screen.findByText("The new password must be different from your current password.")).toBeTruthy();

    mocks.changePassword.mockRejectedValueOnce(new Error("socket hang up"));
    submit();
    expect(await screen.findByText(/Something went wrong/)).toBeTruthy();
  });

  it("never puts the passwords in storage or the address bar", async () => {
    mocks.changePassword.mockResolvedValue(undefined);
    await mount();
    type("Temporary password", TEMP); type("New password", NEW); type("Confirm new password", NEW);
    submit();
    await waitFor(() => expect(mocks.changePassword).toHaveBeenCalled());

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain(NEW);
  });
});
