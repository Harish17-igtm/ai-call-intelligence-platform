"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { logout, roleLabel, useSession } from "@/services/auth";

export default function SuperAdminProfilePage() {
  const session = useSession();
  const router = useRouter();
  const user = session?.user;
  return (
    <SuperAdminPageGuard>
      <PageTitle title="Profile" description="The account you are signed in with. Your session lives only in this browser tab." />
      <Card className="max-w-xl space-y-4 p-6">
        <dl className="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="font-medium text-slate-500">Name</dt><dd className="text-ink">{user?.fullName ?? "—"}</dd>
          <dt className="font-medium text-slate-500">Role</dt><dd className="text-ink">{user === undefined ? "—" : roleLabel(user.roleCode)}</dd>
          <dt className="font-medium text-slate-500">Account id</dt><dd className="text-ink">{user?.userId ?? "—"}</dd>
          <dt className="font-medium text-slate-500">Session ends</dt>
          <dd className="text-ink">{session === null ? "—" : new Date(session.expiresAt * 1000).toLocaleTimeString()} (sign in again after that)</dd>
        </dl>
        <Button variant="secondary" onClick={() => { logout(); router.replace("/login"); }}>Sign out</Button>
      </Card>
    </SuperAdminPageGuard>
  );
}
