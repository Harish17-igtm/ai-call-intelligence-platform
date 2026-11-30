"use client";

import { Card, PageTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { Notice, Stat, StatusBadge, useRemote } from "@/components/super-admin/kit";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { describeAudioMinutes, formatBytes, platformApi } from "@/services/platform";

function PlatformAnalyticsPageContent() {
  const overview = useRemote("overview", () => platformApi.overview());
  const o = overview.data;
  return (
    <>
      <PageTitle title="Platform Analytics" description="System-wide totals across every organization. Figures come directly from the platform database." />
      {overview.loading && o === null && <LoadingState label="Loading platform overview" />}
      {overview.error !== null && <ErrorState message={overview.error} onRetry={overview.reload} />}
      {o !== null && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Organizations" value={o.organizations.total} hint={`${o.organizations.active} active · ${o.organizations.inactive} inactive · ${o.organizations.suspended} suspended`} />
            <Stat label="Active company admins" value={o.companyAdminsActive} />
            <Stat label="Employees" value={o.employeesTotal} hint="Across all organizations" />
            <Stat label="Recordings" value={o.recordings.total} hint={`${o.recordings.thisMonth} uploaded this month`} />
            <Stat label="Storage used" value={formatBytes(o.storageBytes)} hint="Recordings that are not deleted" />
            <Stat label="Audio this month" value={describeAudioMinutes(o.audioMinutesThisMonth, o.recordingsWithoutDurationThisMonth)} hint="From measured recording lengths; recordings without a known length are not counted" />
          </div>
          <Card className="p-5">
            <h2 className="font-semibold text-ink">Subscriptions by status</h2>
            {Object.keys(o.subscriptionsByStatus).length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No subscriptions exist yet.</p>
            ) : (
              <ul className="mt-3 flex flex-wrap gap-3">
                {Object.entries(o.subscriptionsByStatus).map(([status, count]) => (
                  <li key={status} className="flex items-center gap-2 text-sm text-slate-700"><StatusBadge status={status} /> {count}</li>
                ))}
              </ul>
            )}
          </Card>
          <Notice>
            Trend charts and organization comparisons need historical snapshots, which the platform does not store yet. This page shows
            current totals only; it never estimates or invents figures.
          </Notice>
        </div>
      )}
    </>
  );
}

/**
 * The guard wraps the content component, so the data hooks (and therefore every platform API call) exist only for a signed-in Super Admin.
 * A tenant user who opens this URL is redirected without any request being sent with their token.
 */
export default function PlatformAnalyticsPage() {
  return (
    <SuperAdminPageGuard>
      <PlatformAnalyticsPageContent />
    </SuperAdminPageGuard>
  );
}
