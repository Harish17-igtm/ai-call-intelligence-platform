"use client";

import { useRouter } from "next/navigation";
import { ChevronDown, LogOut, Menu, Moon, Sun } from "lucide-react";
import { logout, roleLabel, useSession } from "@/services/auth";
import { useThemeMode } from "@/components/layout/theme-provider";

/** Up to two initials from a display name, for the avatar. */
function initialsOf(name: string | null): string {
  if (name === null) {
    return "…";
  }
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((part) => part.charAt(0).toUpperCase());
  return letters.join("") || "?";
}

export function AppHeader({ onMenu }: { onMenu: () => void }) {
  const session = useSession();
  const router = useRouter();
  const user = session?.user;
  const theme = useThemeMode();
  const canSwitchTheme = user?.roleCode === "COMPANY_ADMIN" || user?.roleCode === "MANAGER" || user?.roleCode === "EMPLOYEE";
  const isSuperAdmin = user?.roleCode === "SUPER_ADMIN";

  function signOut() {
    logout();
    router.replace("/login");
  }

  return (
    <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between border-b border-line bg-white/95 px-4 backdrop-blur sm:px-7">
      <button className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden" aria-label="Open navigation" onClick={onMenu}>
        <Menu size={20} />
      </button>
      <div className="ml-auto flex items-center gap-4">
        {user?.organizationName && <span className="hidden text-sm text-slate-500 sm:inline">{user.organizationName}</span>}
        {isSuperAdmin && theme?.ready && (
          <div role="group" aria-label="Color theme" className="inline-flex items-center gap-1 rounded-lg border border-line bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => theme.setMode("light")}
              aria-label="Light mode"
              aria-pressed={theme.mode === "light"}
              title="Use light mode"
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 ${
                theme.mode === "light" ? "bg-white text-[var(--ui-accent)] shadow-sm" : "text-slate-500 hover:bg-[var(--ui-hover)]"
              }`}
            >
              <Sun size={16} aria-hidden="true" />
              <span className="hidden sm:inline">Light</span>
            </button>
            <button
              type="button"
              onClick={() => theme.setMode("dark")}
              aria-label="Dark mode"
              aria-pressed={theme.mode === "dark"}
              title="Use dark mode"
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 ${
                theme.mode === "dark" ? "bg-white text-[var(--ui-accent)] shadow-sm" : "text-slate-500 hover:bg-[var(--ui-hover)]"
              }`}
            >
              <Moon size={16} aria-hidden="true" />
              <span className="hidden sm:inline">Dark</span>
            </button>
          </div>
        )}
        {canSwitchTheme && theme?.ready && (
          <button
            type="button"
            onClick={theme.toggleMode}
            aria-label={theme.mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            title={theme.mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            className="grid h-10 w-10 place-items-center rounded-lg border border-line bg-slate-50 text-[var(--ui-accent)] transition-colors hover:bg-[var(--ui-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
          >
            {theme.mode === "dark" ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
          </button>
        )}
        {user?.roleCode === "MANAGER" ? (
          <details className="relative border-l border-line pl-4">
            <summary
              aria-label="Manager profile and account actions"
              className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg p-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 [&::-webkit-details-marker]:hidden"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-blue-100 text-xs font-bold text-blue-800" aria-hidden="true">
                {initialsOf(user.fullName)}
              </span>
              <span className="hidden text-left sm:block">
                <span className="block text-sm font-semibold text-slate-800">{user.fullName ?? "Loading…"}</span>
                <span className="block text-xs text-slate-500">{roleLabel(user.roleCode)}</span>
              </span>
              <ChevronDown size={16} aria-hidden="true" className="text-slate-500" />
            </summary>
            <div className="absolute right-0 top-full z-30 mt-2 w-64 rounded-xl border border-line bg-white p-3 shadow-lg">
              <div className="border-b border-line px-2 pb-3">
                <p className="break-words text-sm font-semibold text-ink">{user.fullName ?? "Loading…"}</p>
                <p className="mt-1 text-xs text-slate-500">{roleLabel(user.roleCode)}</p>
                <p className="mt-1 break-words text-xs text-slate-500">{user.organizationName}</p>
              </div>
              <button
                type="button"
                onClick={signOut}
                className="mt-2 flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
              >
                <LogOut size={17} aria-hidden="true" />
                Sign out
              </button>
            </div>
          </details>
        ) : (
          <div className="flex items-center gap-2 border-l border-line pl-4">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-blue-100 text-xs font-bold text-blue-800" aria-hidden="true">
              {initialsOf(user?.fullName ?? null)}
            </div>
            <div className="hidden sm:block">
              <p className="text-sm font-semibold text-slate-800">{user?.fullName ?? "Loading…"}</p>
              <p className="text-xs text-slate-500">{user ? roleLabel(user.roleCode) : ""}</p>
            </div>
            <button
              type="button"
              onClick={signOut}
              className="ml-1 rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={18} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
