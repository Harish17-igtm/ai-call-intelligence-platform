"use client";

import type { ReactNode } from "react";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";

/**
 * Central guard for EVERY page under /super-admin, including pages added later.
 *
 * It reuses the existing session and role check (SuperAdminPageGuard, which reads useSession from services/auth): nothing signed in renders no content
 * (the signed-in layout above sends the visitor to /login); a signed-in account that is not SUPER_ADMIN (Company Admin, Manager, Employee) never
 * mounts the page, so no platform request is made, and is sent to /dashboard. It adds no wrapper element, so the Super Admin theme applied by the
 * signed-in layout above is unchanged. This is a UI convenience only: the backend authenticates every platform request on its own.
 */
export default function SuperAdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <SuperAdminPageGuard>{children}</SuperAdminPageGuard>;
}
