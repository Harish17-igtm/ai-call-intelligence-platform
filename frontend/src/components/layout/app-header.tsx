"use client";

import { useRouter } from "next/navigation";
import { Bell, LogOut, Menu } from "lucide-react";
import { logout, roleLabel, useSession } from "@/services/auth";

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
        <button className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Notifications">
          <Bell size={19} />
          <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-brand-600" />
        </button>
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
      </div>
    </header>
  );
}
