"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AppHeader } from "@/components/layout/app-header";
import { Sidebar } from "@/components/layout/sidebar";
import { ThemeProvider } from "@/components/layout/theme-provider";
import { LoadingState } from "@/components/ui/states";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/services/api";
import { loadCurrentUser, logout, useSession } from "@/services/auth";

/**
 * Layout of every signed-in page (Y4 Stage 4).
 *
 * - Signed out (including after a page refresh, because the session lives only in memory):
 *   nothing protected is rendered; the user is sent to /login.
 * - Signed in: the session is confirmed with the server once (GET /api/auth/me), which also
 *   loads the user's name and current role. A 401 ends the session and leads back to /login.
 * The backend checks every API request on its own; this guard only keeps the UI consistent.
 */
export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const session = useSession();
  const router = useRouter();
  const signedIn = session !== null;
  const needsProfile = session !== null && session.user.fullName === null;
  const roleTheme = session?.user.roleCode === "COMPANY_ADMIN"
    ? "company-admin"
    : session?.user.roleCode === "MANAGER"
      ? "manager"
      : session?.user.roleCode === "EMPLOYEE"
        ? "employee"
        : session?.user.roleCode === "SUPER_ADMIN"
          ? "super-admin"
        : undefined;

  useEffect(() => {
    if (!signedIn) {
      router.replace("/login");
    }
  }, [signedIn, router]);

  useEffect(() => {
    if (needsProfile) {
      // On 401 the session ends, which re-renders this layout and redirects to /login.
      loadCurrentUser().catch((error: unknown) => {
        // The server refuses an account that still has a temporary password (PASSWORD_CHANGE_REQUIRED) or whose organization subscription is not
        // active (SUBSCRIPTION_INACTIVE); both are answered with 403 and do not end the session.
        if (error instanceof ApiError && error.code === "PASSWORD_CHANGE_REQUIRED") router.replace("/change-password");
        else if (error instanceof ApiError && error.code === "SUBSCRIPTION_INACTIVE") setBlocked(error.message);
      });
    }
  }, [needsProfile, router]);

  if (!signedIn) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <LoadingState label="Redirecting to sign in" />
      </main>
    );
  }

  if (blocked !== null) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-start justify-center gap-4 p-6">
        <h1 className="text-xl font-bold text-ink">Access is not available</h1>
        <p role="alert" className="text-sm leading-6 text-slate-700">{blocked}</p>
        <Button variant="secondary" onClick={() => { logout(); router.replace("/login"); }}>Sign out</Button>
      </main>
    );
  }

  return (
    <ThemeProvider roleCode={session.user.roleCode}>
      <div data-role-theme={roleTheme} className="min-h-screen bg-canvas text-ink">
        <Sidebar open={open} onClose={() => setOpen(false)} />
        <div className="min-h-screen md:pl-64">
          <AppHeader onMenu={() => setOpen(true)} />
          <main className="mx-auto max-w-[1440px] p-4 sm:p-7">{children}</main>
        </div>
      </div>
    </ThemeProvider>
  );
}
