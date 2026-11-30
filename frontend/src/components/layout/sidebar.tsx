"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  BarChart3,
  Brain,
  Building2,
  CheckSquare,
  CreditCard,
  Gauge,
  FileText,
  FolderOpen,
  GraduationCap,
  Headphones,
  LayoutDashboard,
  MessageSquare,
  ScrollText,
  Settings,
  UploadCloud,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useSession } from "@/services/auth";

const items = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/organizations", label: "Organizations (preview)", icon: Building2 },
  { href: "/recordings", label: "Recordings", icon: Headphones },
];

/** Day 3 (C12): only employees upload recordings (approved permission recordings.upload). */
const UPLOAD_HREF = "/recordings/upload";
const uploadItem = { href: UPLOAD_HREF, label: "Upload recording", icon: UploadCloud };
const companyAdminItems = [
  { href: "/employees", label: "Employees", icon: Users },
  { href: "/categories", label: "Categories", icon: FolderOpen },
];
const managerItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/manager/team", label: "My Team", icon: Users },
  { href: "/recordings", label: "Team Recordings", icon: Headphones },
  { href: "/manager/performance", label: "Team Performance", icon: BarChart3 },
  { href: "/manager/feedback", label: "Feedback", icon: MessageSquare },
  { href: "/manager/training-requirements", label: "Training Requirements", icon: GraduationCap },
  { href: "/manager/tasks", label: "Team Tasks", icon: CheckSquare },
  { href: "/manager/reports", label: "Team Reports", icon: FileText },
  { href: "/manager/profile", label: "My Profile", icon: UserRound },
];
const superAdminItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/super-admin/company-accounts", label: "Organization Management", icon: Building2 },
  { href: "/super-admin/subscription-plans", label: "Subscription Plans", icon: CreditCard },
  { href: "/super-admin/organization-usage", label: "Organization Usage", icon: Gauge },
  { href: "/super-admin/ai-limits", label: "AI Limits", icon: Brain },
  { href: "/super-admin/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/super-admin/audit-logs", label: "Audit Logs", icon: ScrollText },
  { href: "/super-admin/platform-settings", label: "Platform Settings", icon: Settings },
  { href: "/super-admin/profile", label: "Profile", icon: UserRound },
];

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const roleCode = useSession()?.user.roleCode;
  const canUpload = roleCode === "EMPLOYEE";
  const hasRoleTheme = roleCode === "COMPANY_ADMIN" || roleCode === "MANAGER" || roleCode === "EMPLOYEE" || roleCode === "SUPER_ADMIN";
  const navItems = roleCode === "SUPER_ADMIN"
    ? superAdminItems
    : roleCode === "MANAGER"
      ? managerItems
      : [
        ...items.filter(({ href }) => href !== "/organizations" || roleCode === "SUPER_ADMIN"),
        ...(roleCode === "COMPANY_ADMIN" ? companyAdminItems : []),
        ...(canUpload ? [uploadItem] : []),
      ];
  return (
    <>
      <button
        aria-label="Close navigation"
        onClick={onClose}
        className={`fixed inset-0 z-30 bg-slate-950/40 md:hidden ${open ? "block" : "hidden"}`}
      />
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r transition-transform md:translate-x-0 ${
          hasRoleTheme ? "border-[var(--ui-line)] bg-[var(--ui-sidebar-bg)]" : "border-line bg-white"
        } ${open ? "translate-x-0" : "-translate-x-full"}`}
      >
        <div className={`flex h-[72px] items-center justify-between border-b px-5 ${hasRoleTheme ? "border-[var(--ui-line)]" : "border-line"}`}>
          <Link href="/dashboard" className="flex items-center gap-3">
            {hasRoleTheme ? (
              <svg viewBox="0 0 40 40" width="36" height="36" aria-hidden="true" focusable="false" className="shrink-0">
                <rect width="40" height="40" rx="12" fill="var(--ui-accent)" />
                <path d="M9 21h5l3-8 6 15 3-7h5" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="31" cy="21" r="2" fill="var(--ui-highlight)" />
              </svg>
            ) : (
              <Image src="/logo.svg" alt="" width={36} height={36} priority />
            )}
            <span className={`text-sm font-bold leading-tight ${hasRoleTheme ? "text-[var(--ui-sidebar-text)]" : "text-ink"}`}>
              Call Intelligence
              <span className={`block text-xs font-medium ${hasRoleTheme ? "text-[var(--ui-sidebar-muted)]" : "text-slate-400"}`}>
                AI CALL INTELLIGENCE
              </span>
            </span>
          </Link>
          <button
            className={`rounded p-2 md:hidden ${hasRoleTheme ? "text-[var(--ui-sidebar-muted)] hover:bg-[var(--ui-sidebar-surface)]" : "text-slate-500"}`}
            aria-label="Close menu"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <nav aria-label="Main navigation" className="flex-1 space-y-1 overflow-y-auto px-3 py-5">
          {navItems.map(({ href, label, icon: Icon }) => {
            const active = pathname === href ||
              (roleCode === "SUPER_ADMIN" && href !== "/dashboard" && pathname.startsWith(`${href}/`)) ||
              (roleCode === "MANAGER" && href.startsWith("/manager/") && pathname.startsWith(href)) ||
              (href === "/recordings" && pathname.startsWith("/recordings") && !(canUpload && pathname.startsWith(UPLOAD_HREF)));
            const themedClass = active
              ? "bg-brand-600 text-white shadow-sm"
              : "text-[var(--ui-sidebar-text)] hover:bg-[var(--ui-sidebar-surface)] hover:text-white";
            return (
              <Link
                key={`${href}:${label}`}
                href={href}
                onClick={onClose}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium ${
                  hasRoleTheme ? themedClass : active ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Icon size={18} className={active && hasRoleTheme ? "text-[var(--ui-highlight)]" : undefined} />{label}
              </Link>
            );
          })}
        </nav>
        <div className={`border-t p-4 ${hasRoleTheme ? "border-[var(--ui-line)]" : "border-line"}`}>
          <div className={`rounded-lg p-3 ${hasRoleTheme ? "bg-[var(--ui-sidebar-surface)]" : "bg-slate-50"}`}>
            <p className={`text-xs font-semibold ${hasRoleTheme ? "text-[var(--ui-sidebar-text)]" : "text-slate-700"}`}>
              {roleCode === "MANAGER" ? "Access scope" : roleCode === "SUPER_ADMIN" ? "Platform administration" : "Preview notice"}
            </p>
            <p className={`mt-1 text-xs leading-5 ${hasRoleTheme ? "text-[var(--ui-sidebar-muted)]" : "text-slate-500"}`}>
              {roleCode === "SUPER_ADMIN"
                ? "Super Admin access is enforced by the server on every request."
                : roleCode === "MANAGER"
                ? "Team recordings are limited to your assigned team."
                : "The Organizations page uses demo data and does not save changes. Other pages load real data; access is enforced by the backend."}
            </p>
          </div>
        </div>
      </aside>
    </>
  );
}
