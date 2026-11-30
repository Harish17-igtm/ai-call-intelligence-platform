"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Card, PageTitle } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/states";
import { useSession } from "@/services/auth";

export interface SuperAdminPreviewSection {
  readonly title: string;
  readonly description: string;
}

/** A client-side route guard for the frontend preview; backend authorization is unchanged. */
export function SuperAdminPageGuard({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const isSuperAdmin = session?.user.roleCode === "SUPER_ADMIN";

  useEffect(() => {
    if (session !== null && !isSuperAdmin) {
      router.replace("/dashboard");
    }
  }, [isSuperAdmin, router, session]);

  if (!isSuperAdmin) {
    return <LoadingState label={session === null ? "Checking sign-in" : "Redirecting to dashboard"} />;
  }

  return children;
}

export function SuperAdminPlaceholderPage({
  title,
  description,
  sections,
  notice = "Data unavailable — platform API not implemented.",
}: {
  readonly title: string;
  readonly description: string;
  readonly sections: readonly SuperAdminPreviewSection[];
  readonly notice?: string;
}) {
  return (
    <SuperAdminPageGuard>
      <div className="space-y-6">
        <PageTitle title={title} description={description} />
        <div
          role="status"
          className="rounded-xl border border-[var(--ui-line)] bg-[var(--ui-surface-muted)] p-4 sm:p-5"
        >
          <p className="font-semibold text-ink">Backend integration pending</p>
          <p className="mt-1 text-sm leading-6 text-slate-500">{notice}</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            This page is a visual foundation only. It does not load, change, or save platform data.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {sections.map((section) => (
            <Card key={section.title} className="min-h-40 p-5">
              <div className="flex items-start justify-between gap-3">
                <h2 className="font-semibold text-ink">{section.title}</h2>
                <span className="shrink-0 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700">
                  Unavailable
                </span>
              </div>
              <p className="mt-3 text-sm leading-6 text-slate-500">{section.description}</p>
              <p className="mt-4 border-t border-line pt-3 text-xs text-slate-500">Platform data is not connected.</p>
            </Card>
          ))}
        </div>
      </div>
    </SuperAdminPageGuard>
  );
}
