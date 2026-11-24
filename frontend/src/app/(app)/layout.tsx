"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AppHeader } from "@/components/layout/app-header";
import { Sidebar } from "@/components/layout/sidebar";
import { LoadingState } from "@/components/ui/states";
import { loadCurrentUser, useSession } from "@/services/auth";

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
  const session = useSession();
  const router = useRouter();
  const signedIn = session !== null;
  const needsProfile = session !== null && session.user.fullName === null;

  useEffect(() => {
    if (!signedIn) {
      router.replace("/login");
    }
  }, [signedIn, router]);

  useEffect(() => {
    if (needsProfile) {
      // On 401 the session ends, which re-renders this layout and redirects to /login.
      loadCurrentUser().catch(() => undefined);
    }
  }, [needsProfile]);

  if (!signedIn) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <LoadingState label="Redirecting to sign in" />
      </main>
    );
  }

  return (
    <div className="min-h-screen">
      <Sidebar open={open} onClose={() => setOpen(false)} />
      <div className="min-h-screen md:pl-64">
        <AppHeader onMenu={() => setOpen(true)} />
        <main className="mx-auto max-w-[1440px] p-4 sm:p-7">{children}</main>
      </div>
    </div>
  );
}
