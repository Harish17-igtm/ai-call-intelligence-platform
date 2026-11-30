"use client";

import { Card, PageTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Notice, useRemote } from "@/components/super-admin/kit";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { platformApi } from "@/services/platform";

function PlatformSettingsPageContent() {
  const settings = useRemote("settings", () => platformApi.settings());
  const s = settings.data;
  return (
    <>
      <PageTitle title="Platform Settings" description="The fixed security configuration of the platform, as reported by the server." />
      {settings.loading && s === null && <LoadingState label="Loading platform settings" />}
      {settings.error !== null && <ErrorState message={settings.error} onRetry={settings.reload} />}
      {s !== null && (
        <div className="space-y-6">
          <Notice>{s.note}</Notice>
          <div className="grid gap-4 md:grid-cols-2">
            {s.items.map((item) => (
              <Card key={item.key} className="p-5">
                <h2 className="font-semibold text-ink">{item.label}</h2>
                <p className="mt-2 text-sm leading-6 text-slate-600">{item.value}</p>
              </Card>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The guard wraps the content component, so the data hooks (and therefore every platform API call) exist only for a signed-in Super Admin.
 * A tenant user who opens this URL is redirected without any request being sent with their token.
 */
export default function PlatformSettingsPage() {
  return (
    <SuperAdminPageGuard>
      <PlatformSettingsPageContent />
    </SuperAdminPageGuard>
  );
}
