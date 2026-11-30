"use client";

/**
 * Dashboard (Day 4, C16 -> backend C15 GET /api/dashboard/stats and C13 for recent recordings).
 *
 * Real database numbers only, scoped by the server to the user's role (own, team or organization).
 * Employee view focuses on personal totals and recent recordings; other roles retain the trend chart.
 * Loading, empty and error states; no mock fallback that could hide a failure.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  CheckCircle2,
  CircleAlert,
  Clock3,
  CreditCard,
  Gauge,
  Headphones,
  ScrollText,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { ApiDashboardStats, ApiRecordingPage } from "@/types";
import { Stat, StatusBadge, useRemote } from "@/components/super-admin/kit";
import { describeAudioMinutes, formatBytes, formatDate, platformApi } from "@/services/platform";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { describeRequestError } from "@/services/api";
import { useSession } from "@/services/auth";
import { getDashboardStats } from "@/services/dashboard";
import { formatCallDate, listRecordingHistory } from "@/services/recordings";

const STATUS_TONES = { uploaded: "green", uploading: "amber", failed: "red" } as const;
const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 10;
const MANAGER_PERIODS = [
  { value: "day", label: "Day", range: "Today" },
  { value: "weekly", label: "Weekly", range: "Current week" },
  { value: "monthly", label: "Monthly", range: "Current month" },
] as const;

type ManagerPeriod = (typeof MANAGER_PERIODS)[number]["value"];

function currentDateInRecordingTimeZone(now: Date): string {
  const parts = new Map(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const year = parts.get("year");
  const month = parts.get("month");
  const day = parts.get("day");
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error("The current recording date could not be determined.");
  }
  return `${year}-${month}-${day}`;
}

function managerPeriodDates(period: ManagerPeriod, now: Date = new Date()): { from: string; to: string } {
  const to = currentDateInRecordingTimeZone(now);
  const start = new Date(`${to}T00:00:00.000Z`);
  if (period === "weekly") {
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  } else if (period === "monthly") {
    start.setUTCDate(1);
  }
  return { from: start.toISOString().slice(0, 10), to };
}

function RankedList({
  title,
  description,
  rows,
  empty,
}: {
  title: string;
  description: string;
  rows: { key: string; label: string; value: number; hint?: string }[];
  empty: string;
}) {
  return (
    <Card className="p-5">
      <h2 className="font-semibold">{title}</h2>
      <p className="mt-1 text-xs text-slate-500">{description}</p>
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">{empty}</p>
      ) : (
        <ol className="mt-4 divide-y divide-line">
          {rows.map((row, index) => (
            <li key={row.key} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-700">{row.label}</span>
                {row.hint && <span className="block truncate text-xs text-slate-500">{row.hint}</span>}
              </span>
              <span className="text-sm font-semibold text-ink">{row.value}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  color,
}: {
  label: string;
  value: number | string;
  detail: string;
  icon: LucideIcon;
  color: string;
}) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">{label}</p>
          <p
            className={`mt-2 ${typeof value === "number" ? "text-3xl" : "break-words text-2xl sm:text-3xl"} font-bold tracking-tight text-ink`}
          >
            {value}
          </p>
          <p className="mt-1 text-xs text-slate-500">{detail}</p>
        </div>
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${color}`}>
          <Icon size={20} aria-hidden="true" />
        </span>
      </div>
    </Card>
  );
}

function EmployeeMetricCard({
  label,
  value,
  icon: Icon,
  color,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  color: string;
}) {
  return (
    <Card className="min-w-0 p-4 sm:p-5">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500 sm:text-sm">{label}</p>
          <p className="mt-2 break-all text-2xl font-bold tracking-tight text-ink sm:text-3xl">{value}</p>
        </div>
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg sm:h-10 sm:w-10 ${color}`}>
          <Icon size={19} aria-hidden="true" />
        </span>
      </div>
    </Card>
  );
}

function RecordingStatusCard({ stats, showTotal = true }: { stats: ApiDashboardStats; showTotal?: boolean }) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">{showTotal ? "Recording status" : "Upload status"}</p>
          {showTotal && (
            <>
              <p className="mt-2 text-3xl font-bold tracking-tight text-ink">{stats.totals.recordings}</p>
              <p className="mt-1 text-xs text-slate-500">Total recordings · all time</p>
            </>
          )}
        </div>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600">
          <Headphones size={20} aria-hidden="true" />
        </span>
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3 text-xs">
        <div>
          <dt className="text-slate-500">Uploaded</dt>
          <dd className="mt-1 font-semibold text-emerald-700">{stats.totals.uploaded}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Uploading</dt>
          <dd className="mt-1 font-semibold text-amber-700">{stats.totals.uploading}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Failed</dt>
          <dd className="mt-1 font-semibold text-red-700">{stats.totals.failed}</dd>
        </div>
      </dl>
    </Card>
  );
}

function RecordingTrend({ stats }: { stats: ApiDashboardStats }) {
  const days = stats.byDay;
  const total = days.reduce((sum, day) => sum + day.recordings, 0);
  const max = Math.max(...days.map((day) => day.recordings), 1);
  const points = days
    .map((day, index) => {
      const x = days.length <= 1 ? 300 : 24 + (index * 552) / (days.length - 1);
      const y = 116 - (day.recordings / max) * 96;
      return `${x},${y}`;
    })
    .join(" ");
  const firstDay = days[0];
  const lastDay = days[days.length - 1];

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">Recording activity</h2>
          <p className="mt-1 text-xs text-slate-500">Daily recordings by call date · last 30 days</p>
        </div>
        <Badge tone="blue">{total} recording{total === 1 ? "" : "s"}</Badge>
      </div>
      {total === 0 ? (
        <p className="mt-6 text-sm text-slate-500">No recordings by call date in this 30-day period.</p>
      ) : (
        <>
          <div className="mt-5">
            <svg
              viewBox="0 0 600 132"
              className="h-36 w-full"
              aria-hidden="true"
              focusable="false"
              preserveAspectRatio="none"
            >
              <line x1="24" y1="116" x2="576" y2="116" stroke="#e6eaf0" strokeWidth="1" />
              <line x1="24" y1="68" x2="576" y2="68" stroke="#e6eaf0" strokeWidth="1" strokeDasharray="4 5" />
              <polyline
                points={points}
                fill="none"
                stroke="#2563eb"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          {firstDay && lastDay && (
            <div className="flex justify-between text-xs text-slate-500" aria-hidden="true">
              <span>{formatCallDate(firstDay.date)}</span>
              <span>{formatCallDate(lastDay.date)}</span>
            </div>
          )}
          <table className="sr-only">
            <caption>
              Daily recordings by call date over the last 30 days, {total} in total
            </caption>
            <thead>
              <tr>
                <th scope="col">Call date</th>
                <th scope="col">Recordings</th>
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.date}>
                  <th scope="row">{formatCallDate(day.date)}</th>
                  <td>{day.recordings}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}

function RecentRecordings({
  result,
  scope,
  page,
  pageSize,
  loading,
  error,
  onPageChange,
  onPageSizeChange,
  onRetry,
  previewOnly = false,
}: {
  result: ApiRecordingPage | null;
  scope: ApiDashboardStats["scope"];
  page: number;
  pageSize: number;
  loading: boolean;
  error: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onRetry: () => void;
  previewOnly?: boolean;
}) {
  const title =
    scope === "organization" ? "Recent organization recordings" : scope === "team" ? "Recent team recordings" : "My recent recordings";
  const totalPages = result === null ? 1 : Math.max(1, Math.ceil(result.total / result.pageSize));
  const firstShown = result === null || result.recordings.length === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const lastShown = result === null || result.recordings.length === 0 ? 0 : firstShown + result.recordings.length - 1;
  const resultSummary =
    loading || error !== "" || result === null
      ? ""
      : result.total === 0
        ? "No recordings found."
        : previewOnly
          ? `Showing ${result.recordings.length} of ${result.total} recordings, latest first.`
          : `Showing ${firstShown}–${lastShown} of ${result.total} recordings. Page ${result.page} of ${totalPages}.`;

  return (
    <Card className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="font-semibold">{title}</h2>
          <p className="mt-1 text-xs text-slate-500">Latest call dates in your permitted view</p>
        </div>
        <Link href="/recordings" className="text-sm font-semibold text-brand-700 hover:underline">
          {previewOnly ? "View all recordings" : "View all"}
        </Link>
      </div>
      <p role="status" className="sr-only">
        {loading ? "Loading recent recordings." : resultSummary}
      </p>
      <div aria-busy={loading}>
        {loading && (
          <div className="px-5">
            <LoadingState label="Loading recent recordings" />
          </div>
        )}
        {!loading && error !== "" && (
          <div className="p-4">
            <ErrorState message={error} onRetry={onRetry} />
          </div>
        )}
        {!loading && error === "" && result !== null && result.recordings.length === 0 && (
          <EmptyState
            title={result.total > 0 ? "No recordings on this page" : "No recordings yet"}
            description={
              result.total > 0
                ? "There are no recordings on this page. Try the previous page."
                : "Recordings in your permitted view will appear here."
            }
          />
        )}
        {!loading && error === "" && result !== null && result.recordings.length > 0 && (
          <ul className="divide-y divide-line">
            {result.recordings.map((recording) => (
              <li key={recording.recordingId}>
                <Link
                  href={`/recordings/${recording.recordingId}`}
                  className="flex min-h-16 items-center gap-3 px-5 py-4 hover:bg-slate-50/70"
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500">
                    <AudioLines size={17} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">{recording.originalFilename}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {recording.employee.fullName} · {recording.categoryName} · {formatCallDate(recording.recordingDate)}
                    </span>
                  </span>
                  <Badge tone={STATUS_TONES[recording.uploadStatus]}>
                    {recording.uploadStatus === "uploaded" ? "Uploaded" : recording.uploadStatus === "failed" ? "Failed" : "Uploading"}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!previewOnly && (
        <nav
          aria-label="Recent recordings pages"
          className="flex min-w-0 flex-col items-start justify-between gap-3 border-t border-line px-5 py-3 text-sm text-slate-600 sm:flex-row sm:items-center"
        >
          <div className="flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2 sm:w-auto">
            <div className="flex min-w-0 items-center gap-3">
              <label htmlFor="dashboard-recordings-page-size">Per page</label>
              <select
                id="dashboard-recordings-page-size"
                value={pageSize}
                onChange={(event) => onPageSizeChange(Number(event.target.value))}
                disabled={loading}
                className="min-h-10 w-20 max-w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:border-brand-600 focus:ring-brand-600 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </div>
            <span className="min-w-0 basis-full break-words text-xs sm:basis-auto sm:text-sm">
              {result !== null && !loading && error === ""
                ? `Showing ${firstShown}–${lastShown} of ${result.total} · page ${result.page} of ${totalPages}`
                : loading
                  ? `Loading page ${page}`
                  : ""}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              aria-label="Previous page of recent recordings"
              disabled={loading || page <= 1}
              onClick={() => onPageChange(page - 1)}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="secondary"
              aria-label="Next page of recent recordings"
              disabled={loading || result === null || page >= totalPages}
              onClick={() => onPageChange(page + 1)}
            >
              Next
            </Button>
          </div>
        </nav>
      )}
    </Card>
  );
}

function SuperAdminDashboard() {
  const overview = useRemote("sa-overview", () => platformApi.overview());
  const activity = useRemote("sa-activity", () => platformApi.auditLogs({ page: 1, pageSize: 6 }));
  const o = overview.data;
  const shortcuts = [
    { href: "/super-admin/company-accounts", label: "Company accounts", icon: Users },
    { href: "/super-admin/subscription-plans", label: "Subscription plans", icon: CreditCard },
    { href: "/super-admin/organization-usage", label: "Organization usage", icon: Gauge },
    { href: "/super-admin/audit-logs", label: "Audit logs", icon: ScrollText },
  ];

  return (
    <div className="space-y-6">
      <PageTitle title="Platform Dashboard" description="A live overview of every organization on the platform." />
      {overview.loading && o === null && <LoadingState label="Loading platform overview" />}
      {overview.error !== null && <ErrorState message={overview.error} onRetry={overview.reload} />}
      {o !== null && (
        <section aria-label="Platform overview metrics" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Total organizations" value={o.organizations.total} />
          <Stat label="Active organizations" value={o.organizations.active} />
          <Stat label="Suspended organizations" value={o.organizations.suspended} />
          <Stat label="Active company admins" value={o.companyAdminsActive} />
          <Stat label="Employees" value={o.employeesTotal} />
          <Stat label="Recordings" value={o.recordings.total} hint={`${o.recordings.thisMonth} this month`} />
          <Stat label="Storage used" value={formatBytes(o.storageBytes)} />
          <Stat label="Audio this month" value={describeAudioMinutes(o.audioMinutesThisMonth, o.recordingsWithoutDurationThisMonth)} />
        </section>
      )}

      <section aria-label="Platform activity panels" className="grid gap-4 lg:grid-cols-2">
        <Card className="border-[var(--ui-line)] p-5">
          <h2 className="font-semibold text-ink">Subscription distribution</h2>
          {o === null ? <p className="mt-4 text-sm text-slate-500">{overview.error === null ? "Loading…" : "Unavailable."}</p> : Object.keys(o.subscriptionsByStatus).length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No subscriptions exist yet.</p>
          ) : (
            <ul className="mt-4 flex flex-wrap gap-3">
              {Object.entries(o.subscriptionsByStatus).map(([status, count]) => <li key={status} className="flex items-center gap-2 text-sm text-slate-700"><StatusBadge status={status} /> {count}</li>)}
            </ul>
          )}
        </Card>
        <Card className="border-[var(--ui-line)] p-5">
          <h2 className="font-semibold text-ink">Recent platform activity</h2>
          {activity.loading && activity.data === null && <LoadingState label="Loading activity" />}
          {activity.error !== null && <ErrorState message={activity.error} onRetry={activity.reload} />}
          {activity.data !== null && (activity.data.items.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No audit events yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line text-sm">
              {activity.data.items.map((row) => (
                <li key={row.auditLogId} className="py-2"><p className="font-mono text-xs text-slate-700">{row.action}</p><p className="text-xs text-slate-500">{row.actorName ?? "System"} · {formatDate(row.createdAt)}</p></li>
              ))}
            </ul>
          ))}
        </Card>
      </section>

      <Card className="border-[var(--ui-line)] p-5 sm:p-6">
        <h2 className="font-semibold text-ink">Quick actions</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {shortcuts.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} className="flex min-h-14 items-center gap-3 rounded-lg border border-[var(--ui-line)] bg-[var(--ui-surface-muted)] px-4 py-3 font-medium text-ink transition-colors hover:bg-brand-50">
              <Icon size={18} aria-hidden="true" className="shrink-0 text-brand-600" />
              {label}
            </Link>
          ))}
        </div>
      </Card>
    </div>
  );
}

export default function DashboardPage() {
  const session = useSession();
  const roleCode = session?.user.roleCode ?? "";
  const [stats, setStats] = useState<ApiDashboardStats | null>(null);
  const [recentPage, setRecentPage] = useState<ApiRecordingPage | null>(null);
  const [recentPageNumber, setRecentPageNumber] = useState(1);
  const [recentPageSize, setRecentPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [recentLoading, setRecentLoading] = useState(true);
  const [recentError, setRecentError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const recentRequestInFlight = useRef(false);
  const recentRequestPageSize = roleCode === "COMPANY_ADMIN" ? 5 : recentPageSize;
  const [managerPeriod, setManagerPeriod] = useState<ManagerPeriod>("weekly");
  const [managerPeriodTotal, setManagerPeriodTotal] = useState<number | null>(null);
  const [managerPeriodLoading, setManagerPeriodLoading] = useState(false);
  const [managerPeriodError, setManagerPeriodError] = useState("");

  // Loads on first view and again whenever "Try again" is pressed after a failure.
  useEffect(() => {
    if (roleCode === "" || roleCode === "SUPER_ADMIN") {
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    getDashboardStats()
      .then((loadedStats) => {
        if (!cancelled) setStats(loadedStats);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(describeRequestError(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey, roleCode]);

  useEffect(() => {
    if (roleCode === "" || roleCode === "SUPER_ADMIN") {
      return;
    }

    let cancelled = false;
    recentRequestInFlight.current = true;
    setRecentLoading(true);
    setRecentError("");
    listRecordingHistory({
      page: recentPageNumber,
      pageSize: recentRequestPageSize,
      from: "",
      to: "",
      uploadStatus: "",
      search: "",
      employeeId: "",
      sortBy: "",
      sortDirection: "desc",
    })
      .then((result) => {
        if (!cancelled) setRecentPage(result);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setRecentPage(null);
          setRecentError(describeRequestError(reason));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setRecentLoading(false);
          recentRequestInFlight.current = false;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [recentPageNumber, recentRequestPageSize, reloadKey, roleCode]);

  useEffect(() => {
    if (roleCode !== "MANAGER") {
      return;
    }

    const { from, to } = managerPeriodDates(managerPeriod);
    let cancelled = false;
    setManagerPeriodLoading(true);
    setManagerPeriodError("");
    setManagerPeriodTotal(null);
    listRecordingHistory({
      page: 1,
      pageSize: 1,
      from,
      to,
      uploadStatus: "uploaded",
      search: "",
      employeeId: "",
      sortBy: "",
      sortDirection: "desc",
    })
      .then((result) => {
        if (!cancelled) {
          setManagerPeriodTotal(result.total);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setManagerPeriodError(describeRequestError(reason));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setManagerPeriodLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [managerPeriod, reloadKey, roleCode]);

  if (roleCode === "SUPER_ADMIN") {
    return <SuperAdminDashboard />;
  }

  function changeRecentPage(page: number) {
    if (recentRequestInFlight.current || recentLoading) {
      return;
    }
    recentRequestInFlight.current = true;
    setRecentPageNumber(page);
  }

  function changeRecentPageSize(pageSize: number) {
    if (recentRequestInFlight.current || recentLoading || pageSize === recentPageSize) {
      return;
    }
    recentRequestInFlight.current = true;
    setRecentPageNumber(1);
    setRecentPageSize(pageSize);
  }

  if (loading) {
    return (
      <>
        <PageTitle title="Dashboard" description="An overview of call activity." />
        <LoadingState label="Loading the dashboard" />
      </>
    );
  }
  if (error !== "" || stats === null) {
    return (
      <>
        <PageTitle title="Dashboard" description="An overview of call activity." />
        <ErrorState message={error || "The dashboard could not be loaded."} onRetry={() => setReloadKey((key) => key + 1)} />
      </>
    );
  }

  const expectedScope =
    roleCode === "COMPANY_ADMIN" ? "organization" : roleCode === "MANAGER" ? "team" : roleCode === "EMPLOYEE" ? "own" : null;

  if (expectedScope === null || expectedScope !== stats.scope) {
    return (
      <>
        <PageTitle title="Dashboard" description="Dashboard data is limited to your current authorized role." />
        <ErrorState
          message="Your dashboard could not be matched to the current account role. Please try again."
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      </>
    );
  }

  const organizationName = session?.user.organizationName?.trim();
  const fullName = session?.user.fullName?.trim();
  const title =
    stats.scope === "organization"
      ? organizationName || "Organization dashboard"
      : stats.scope === "team"
        ? "Team dashboard"
        : "My recordings";
  const description =
    stats.scope === "organization"
      ? "Organization activity and employee contributions."
      : stats.scope === "team"
        ? "Activity and recordings for your direct reports."
        : "Your personal recording workspace.";
  const welcome = fullName ? `Welcome, ${fullName}` : null;

  if (stats.scope === "own") {
    return (
      <div className="space-y-5 sm:space-y-6">
        <section className="rounded-2xl border border-blue-100 bg-white p-5 shadow-soft sm:p-7">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand-700">Employee dashboard</p>
              <h1 className="mt-2 break-words text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                {welcome ?? "Your call workspace"}
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                Review your recording activity and keep track of recent calls.
              </p>
            </div>
            <Badge tone="blue">My recordings</Badge>
          </div>
        </section>

        <div className="grid min-w-0 grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
          <EmployeeMetricCard label="Total recordings" value={stats.totals.recordings} icon={AudioLines} color="bg-blue-50 text-blue-700" />
          <EmployeeMetricCard label="Uploaded" value={stats.totals.uploaded} icon={CheckCircle2} color="bg-emerald-50 text-emerald-700" />
          <EmployeeMetricCard label="Uploading" value={stats.totals.uploading} icon={Clock3} color="bg-amber-50 text-amber-700" />
          <EmployeeMetricCard label="Failed" value={stats.totals.failed} icon={CircleAlert} color="bg-red-50 text-red-700" />
        </div>

        <RecentRecordings
          result={recentPage}
          scope={stats.scope}
          page={recentPageNumber}
          pageSize={recentPageSize}
          loading={recentLoading}
          error={recentError}
          onPageChange={changeRecentPage}
          onPageSizeChange={changeRecentPageSize}
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      </div>
    );
  }

  if (stats.scope === "organization") {
    return (
      <div className="-mx-4 -mt-4 -mb-4 min-h-[calc(100vh-72px)] bg-canvas p-4 sm:-mx-7 sm:-mt-7 sm:-mb-7 sm:p-7">
        <div className="space-y-5 sm:space-y-6">
          <section className="rounded-2xl border border-blue-100 bg-white p-5 shadow-soft sm:p-7">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0 border-l-4 border-brand-600 pl-4">
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-brand-700">Company admin workspace</p>
                <h1 className="mt-2 break-words text-2xl font-bold tracking-tight text-ink sm:text-3xl">{title}</h1>
                <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>
                {welcome && <p className="mt-2 text-sm font-medium text-slate-600">{welcome}</p>}
              </div>
              <Badge tone="blue">Whole organization</Badge>
            </div>
          </section>

          <div className="grid gap-4 sm:grid-cols-2">
            {stats.employees !== null && (
              <MetricCard
                label="Employees"
                value={stats.employees.total}
                detail={`${stats.employees.active} active`}
                icon={Users}
                color="bg-blue-50 text-blue-700"
              />
            )}
            <RecordingStatusCard stats={stats} />
          </div>

          <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-white p-4 shadow-soft sm:flex-row sm:items-center sm:justify-between sm:p-5">
            <div className="min-w-0">
              <h2 className="font-semibold text-ink">Recording period</h2>
              <p id="dashboard-period-unavailable" role="status" className="mt-1 max-w-2xl text-sm leading-5 text-slate-600">
                Upload-time totals for day, week, and month are unavailable from the current API. No period estimates are shown.
              </p>
            </div>
            <div role="group" aria-label="Recording period filters" aria-describedby="dashboard-period-unavailable" className="flex w-full shrink-0 rounded-lg border border-line bg-slate-50 p-1 sm:w-auto">
              {["Day", "Weekly", "Monthly"].map((period) => (
                <button
                  key={period}
                  type="button"
                  disabled
                  className="min-h-10 flex-1 cursor-not-allowed rounded-md px-3 text-sm font-medium text-slate-400 sm:flex-none"
                  title="Upload-time totals are unavailable"
                >
                  {period}
                </button>
              ))}
            </div>
          </section>

          <div className="grid gap-5 lg:grid-cols-2">
            <RankedList
              title="Recording categories"
              description="Categories with recording activity in your organization"
              rows={stats.byCategory.map((item) => ({ key: item.categoryId, label: item.name, value: item.recordings }))}
              empty="No category activity to show yet."
            />
            <RankedList
              title="Employee contributions"
              description="Employees with the most recordings in your organization"
              rows={stats.byEmployee.map((item) => ({
                key: item.employeeId,
                label: item.fullName,
                hint: item.employeeCode,
                value: item.recordings,
              }))}
              empty="No employee recording activity to show yet."
            />
          </div>

          <RecentRecordings
            result={recentPage}
            scope={stats.scope}
            page={recentPageNumber}
            pageSize={recentRequestPageSize}
            loading={recentLoading}
            error={recentError}
            onPageChange={changeRecentPage}
            onPageSizeChange={changeRecentPageSize}
            onRetry={() => setReloadKey((key) => key + 1)}
            previewOnly
          />
        </div>
      </div>
    );
  }

  const teamPeriodDates = managerPeriodDates(managerPeriod);
  const teamPeriodRange = `${formatCallDate(teamPeriodDates.from)} – ${formatCallDate(teamPeriodDates.to)}`;
  const teamPeriodLabel =
    managerPeriod === "day" ? "Today" : managerPeriod === "weekly" ? "Current week" : "Current month";

  return (
    <div className="-mx-4 -mt-4 -mb-4 relative min-h-[calc(100vh-72px)] bg-[var(--ui-canvas)] p-4 sm:-mx-7 sm:-mt-7 sm:-mb-7 sm:p-7">
      <div className="space-y-5 sm:space-y-6">
        <section className="rounded-2xl border border-[var(--ui-line)] bg-white p-5 shadow-soft sm:p-7">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0 border-l-4 border-[var(--ui-accent)] pl-4">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ui-accent)]">Manager dashboard</p>
              <h1 className="mt-2 break-words text-2xl font-bold tracking-tight text-ink sm:text-3xl">Team overview</h1>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {welcome ? `${welcome}. ` : ""}Monitor recordings and activity for your assigned team.
              </p>
            </div>
            <Badge tone="blue">Manager</Badge>
          </div>
        </section>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 [&>section]:border-[var(--ui-line)] [&>section]:shadow-soft">
          <MetricCard
            label="Assigned employees"
            value={stats.employees?.total ?? "Unavailable"}
            detail={stats.employees ? `${stats.employees.active} active` : "Assigned team totals are unavailable."}
            icon={Users}
            color="bg-brand-50 text-brand-600"
          />
          <MetricCard
            label="Team recordings"
            value={
              managerPeriodLoading
                ? "Loading…"
                : managerPeriodTotal === null
                  ? "Unavailable"
                  : managerPeriodTotal.toLocaleString()
            }
            detail={
              managerPeriodError
                ? "Could not load this period's count."
                : `Uploaded recordings by call date · ${teamPeriodLabel}`
            }
            icon={Headphones}
            color="bg-brand-50 text-brand-600"
          />
          <MetricCard
            label="AI reports completed"
            value="Unavailable"
            detail="AI analysis is not implemented yet."
            icon={CheckCircle2}
            color="bg-brand-50 text-brand-600"
          />
          <MetricCard
            label="Training needs identified"
            value="Unavailable"
            detail="No training-requirement data is available."
            icon={CircleAlert}
            color="bg-brand-50 text-brand-600"
          />
        </div>

        <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-[var(--ui-line)] bg-white p-4 shadow-soft sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="min-w-0 [&>section]:border-[var(--ui-line)] [&>section]:shadow-soft">
            <h2 className="font-semibold text-ink">Recording period</h2>
            <p className="mt-1 text-sm leading-5 text-slate-600">
              {teamPeriodRange} · counts use call date, not upload timestamp.
            </p>
          </div>
          <div role="group" aria-label="Recording period" className="flex w-full shrink-0 rounded-lg border border-[var(--ui-line)] bg-[var(--ui-surface-muted)] p-1 sm:w-auto">
            {MANAGER_PERIODS.map((period) => (
              <button
                key={period.value}
                type="button"
                aria-pressed={managerPeriod === period.value}
                onClick={() => setManagerPeriod(period.value)}
                className={`min-h-10 flex-1 rounded-md px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 sm:flex-none ${
                  managerPeriod === period.value ? "bg-brand-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {period.label}
              </button>
            ))}
          </div>
        </section>
        {managerPeriodError && <ErrorState message={managerPeriodError} onRetry={() => setReloadKey((key) => key + 1)} />}

        <section aria-labelledby="manager-quick-access-title" className="rounded-xl border border-[var(--ui-line)] bg-white/95 p-4 shadow-soft sm:p-5">
          <h2 id="manager-quick-access-title" className="font-semibold text-ink">Quick access</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Link
              href="#assigned-team"
              className="group flex min-h-16 items-center gap-3 rounded-xl border border-[var(--ui-line)] bg-[var(--ui-surface-muted)] p-4 transition-colors hover:border-brand-600 hover:bg-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600">
                <Users size={19} aria-hidden="true" />
              </span>
              <span className="font-semibold text-ink">Team contributions</span>
            </Link>
            <Link
              href="/recordings"
              className="group flex min-h-16 items-center gap-3 rounded-xl border border-[var(--ui-line)] bg-[var(--ui-surface-muted)] p-4 transition-colors hover:border-brand-600 hover:bg-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600">
                <Headphones size={19} aria-hidden="true" />
              </span>
              <span className="font-semibold text-ink">Team recordings</span>
            </Link>
          </div>
        </section>

        <div className="grid gap-5 xl:grid-cols-[1.15fr_1fr]">
          <section id="assigned-team" aria-labelledby="assigned-team-title" className="min-w-0 [&>section]:border-[var(--ui-line)] [&>section]:shadow-soft">
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ui-line)] px-5 py-4">
                <div>
                  <h2 id="assigned-team-title" className="font-semibold text-ink">Assigned team members</h2>
                  <p className="mt-1 text-xs text-slate-500">Top contributors available from current team activity</p>
                </div>
                <Badge tone="blue">{stats.employees?.total ?? "Unavailable"} assigned</Badge>
              </div>
              {stats.byEmployee.length === 0 ? (
                <EmptyState
                  title={stats.employees?.total === 0 ? "No assigned employees" : "No team contributions yet"}
                  description="The current Manager API provides team totals but does not include a complete employee directory."
                />
              ) : (
                <div className="overflow-x-auto [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-[var(--ui-hover)]">
                  <table className="w-full text-left text-sm">
                    <caption className="sr-only">Top team members by recording count</caption>
                    <thead className="bg-[var(--ui-surface-muted)] text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th scope="col" className="px-5 py-3 font-semibold">Employee</th>
                        <th scope="col" className="px-5 py-3 text-right font-semibold">Recordings</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ui-line)]">
                      {stats.byEmployee.map((employee) => (
                        <tr key={employee.employeeId}>
                          <td className="min-w-0 px-5 py-3">
                            <span className="block break-words font-medium text-ink">{employee.fullName}</span>
                            <span className="mt-0.5 block text-xs text-slate-500">{employee.employeeCode}</span>
                          </td>
                          <td className="px-5 py-3 text-right font-semibold text-ink">{employee.recordings.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="border-t border-[var(--ui-line)] px-5 py-3 text-xs leading-5 text-slate-500">
                The API returns at most 10 team members with recordings. Members without recordings and department, status, and profile details are not available here.
              </p>
            </Card>
          </section>
          <RecordingTrend stats={stats} />
        </div>

        <RecentRecordings
          result={recentPage}
          scope={stats.scope}
          page={recentPageNumber}
          pageSize={recentPageSize}
          loading={recentLoading}
          error={recentError}
          onPageChange={changeRecentPage}
          onPageSizeChange={changeRecentPageSize}
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      </div>
    </div>
  );
}
