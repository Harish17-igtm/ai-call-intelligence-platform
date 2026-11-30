"use client";

import { useEffect, useState } from "react";
import type { ApiDashboardStats } from "@/types";
import { Card, PageTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { describeRequestError } from "@/services/api";
import { useSession } from "@/services/auth";
import { getDashboardStats } from "@/services/dashboard";

type LoadState = "loading" | "ready" | "error";

export default function CategoriesPage() {
  const isAdmin = useSession()?.user.roleCode === "COMPANY_ADMIN";
  const [stats, setStats] = useState<ApiDashboardStats | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!isAdmin) {
      return;
    }

    let cancelled = false;
    setLoadState("loading");
    setLoadError("");

    getDashboardStats().then(
      (loadedStats) => {
        if (cancelled) {
          return;
        }
        if (loadedStats.scope !== "organization") {
          setLoadError("Organization category activity is unavailable for this account.");
          setLoadState("error");
          return;
        }
        setStats(loadedStats);
        setLoadState("ready");
      },
      (failure: unknown) => {
        if (!cancelled) {
          setLoadError(describeRequestError(failure));
          setLoadState("error");
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [isAdmin, reloadKey]);

  if (!isAdmin) {
    return (
      <>
        <PageTitle title="Categories" description="Recording categories used by your organization." />
        <Card>
          <EmptyState title="Not available for your role" description="Category activity is available to company administrators." />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageTitle title="Categories" description="Recording categories with activity in your organization." />
      <Card className="mb-5 p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-ink">About this list</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">
          The current dashboard API returns up to 50 categories that have recording activity. This is not the full category catalogue;
          categories without activity and results beyond that limit are not available here.
        </p>
      </Card>

      <Card className="overflow-hidden">
        {loadState === "loading" && (
          <div className="px-5">
            <LoadingState label="Loading categories" />
          </div>
        )}
        {loadState === "error" && (
          <div className="p-5">
            <ErrorState message={loadError} onRetry={() => setReloadKey((key) => key + 1)} />
          </div>
        )}
        {loadState === "ready" && stats?.byCategory.length === 0 && (
          <EmptyState title="No category activity yet" description="Categories will appear here when the dashboard API reports recordings for them." />
        )}
        {loadState === "ready" && stats && stats.byCategory.length > 0 && (
          <ul className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
            {stats.byCategory.map((category) => (
              <li key={category.categoryId} className="flex min-w-0 items-center justify-between gap-4 rounded-xl border border-line bg-white p-4">
                <div className="min-w-0">
                  <h2 className="break-words font-semibold text-ink">{category.name}</h2>
                  <p className="mt-1 text-xs text-slate-500">Recordings in dashboard activity</p>
                </div>
                <p className="shrink-0 rounded-lg bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800">
                  {category.recordings.toLocaleString()}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
