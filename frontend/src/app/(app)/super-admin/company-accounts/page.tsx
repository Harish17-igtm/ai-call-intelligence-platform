"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { Notice, Pager, ReasonDialog, StatusBadge, useRemote } from "@/components/super-admin/kit";
import { CreateOrganizationDialog, OrganizationCreatedDialog, SubscriptionDialog, type SubscriptionDialogState } from "@/components/super-admin/organization-dialogs";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { formatBytes, formatDate, platformApi, type CompanyAdminRow, type CreatedOrganization, type OrganizationDetail, type OrganizationSummary } from "@/services/platform";

const PAGE_SIZE = 20;
const STATUSES = ["active", "inactive", "suspended"] as const;

type Pending =
  | { readonly kind: "organization"; readonly id: string; readonly name: string; readonly status: string }
  | { readonly kind: "admin"; readonly id: string; readonly name: string; readonly status: string };

function OrganizationDetailModal({ id, version, onClose, onSubscription }: { id: string | null; version: number; onClose: () => void; onSubscription: (mode: "assign" | "renew" | "cancel", detail: OrganizationDetail) => void }) {
  const detail = useRemote(`org:${id ?? ""}:${String(version)}`, () => (id === null ? Promise.resolve(null) : platformApi.organization(id)));
  const d = detail.data;
  return (
    <Modal open={id !== null} title={d?.companyName ?? "Organization"} description="Subscription, usage and company administrators." onClose={onClose}>
      {detail.loading && d === null && <LoadingState label="Loading organization" />}
      {detail.error !== null && <ErrorState message={detail.error} onRetry={detail.reload} />}
      {d !== null && d !== undefined && (
        <div className="space-y-5 text-sm">
          <dl className="grid gap-2 sm:grid-cols-[9rem_1fr]">
            <dt className="text-slate-500">Code</dt><dd>{d.organizationCode}</dd>
            <dt className="text-slate-500">Status</dt><dd><StatusBadge status={d.status} /></dd>
            <dt className="text-slate-500">Contact</dt><dd>{[d.contactPerson, d.email, d.phone].filter(Boolean).join(" · ") || "—"}</dd>
            <dt className="text-slate-500">Employees</dt><dd>{d.employeeCount}</dd>
            <dt className="text-slate-500">Recordings</dt><dd>{d.usage.recordings} ({formatBytes(d.usage.storageBytes)})</dd>
            <dt className="text-slate-500">Created</dt><dd>{formatDate(d.createdAt)}</dd>
          </dl>
          <div>
            <h3 className="font-semibold text-ink">Subscription</h3>
            {d.subscription === null ? <p className="mt-1 text-slate-500">No current subscription. The organization keeps working; assign a plan to set its limits and dates.</p> : (
              <div className="mt-1 space-y-1 text-slate-600">
                <p>{d.subscription.plan.planName} · <StatusBadge status={d.subscription.status} /></p>
                <p>Starts {d.subscription.startDate ?? "—"} · ends {d.subscription.endDate ?? "no end date"} · renewal {d.subscription.renewalDate ?? "—"}</p>
                <p>Employees limit {d.subscription.limits.maxEmployees ?? "unlimited"}, AI analyses / month {d.subscription.limits.monthlyAiAnalyses ?? "unlimited"}</p>
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              {d.subscription === null ? <Button variant="secondary" onClick={() => onSubscription("assign", d)}>Assign plan</Button> : (
                <>
                  <Button variant="secondary" onClick={() => onSubscription("renew", d)}>Renew / change end date</Button>
                  <Button variant="danger" onClick={() => onSubscription("cancel", d)}>Cancel subscription</Button>
                </>
              )}
            </div>
          </div>
          <div>
            <h3 className="font-semibold text-ink">Company administrators</h3>
            {d.companyAdmins.length === 0 ? <p className="mt-1 text-slate-500">None yet.</p> : (
              <ul className="mt-1 divide-y divide-line">
                {d.companyAdmins.map((a) => (
                  <li key={a.userId} className="flex items-center justify-between gap-3 py-2"><span>{a.fullName} <span className="text-slate-500">({a.email})</span></span><StatusBadge status={a.status} /></li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function CompanyAccountsPageContent() {
  const [tab, setTab] = useState<"organizations" | "admins">("organizations");
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [viewId, setViewId] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedOrganization | null>(null);
  const [subDialog, setSubDialog] = useState<SubscriptionDialogState>(null);
  const [detailVersion, setDetailVersion] = useState(0);

  const organizations = useRemote(JSON.stringify(["o", tab, page, q, status]), () =>
    tab === "organizations" ? platformApi.organizations({ page, pageSize: PAGE_SIZE, q: q.trim() || undefined, status: status || undefined }) : Promise.resolve(null));
  const admins = useRemote(JSON.stringify(["a", tab, page, q, status]), () =>
    tab === "admins" ? platformApi.companyAdmins({ page, pageSize: PAGE_SIZE, q: q.trim() || undefined, status: status || undefined }) : Promise.resolve(null));

  const switchTab = (next: "organizations" | "admins") => { setTab(next); setPage(1); setQ(""); setStatus(""); setNotice(null); };
  const target = pending === null ? null : pending.status === "active" ? "suspended" : "active";

  async function confirm(reason: string): Promise<void> {
    if (pending === null || target === null) return;
    if (pending.kind === "organization") await platformApi.setOrganizationStatus(pending.id, target, reason);
    else await platformApi.setCompanyAdminStatus(pending.id, target, reason);
    setNotice(`${pending.name} is now ${target}. The change was recorded in the audit log.`);
    organizations.reload(); admins.reload();
  }

  const list = tab === "organizations" ? organizations : admins;
  return (
    <>
      <PageTitle title="Company Accounts" description="Organizations on the platform and their company administrators." action={<Button onClick={() => setCreating(true)}>New organization</Button>} />
      <div className="mb-4"><Notice>Create an organization together with its first company administrator, assign a plan, and review, suspend or reactivate accounts. You enter the permanent password for the first company administrator when you create the organization, and they can sign in with it straight away. Every change is audited.</Notice></div>
      <div role="tablist" aria-label="Account type" className="mb-4 flex gap-2">
        {([["organizations", "Organizations"], ["admins", "Company admins"]] as const).map(([key, label]) => (
          <Button key={key} role="tab" aria-selected={tab === key} variant={tab === key ? "primary" : "secondary"} onClick={() => switchTab(key)}>{label}</Button>
        ))}
      </div>
      <Card className="mb-5 grid gap-4 p-4 sm:grid-cols-2">
        <Input label="Search" name="search" value={q} placeholder={tab === "organizations" ? "Company name or code" : "Name or email"} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <Select label="Status" name="status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All</option>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
      </Card>
      {notice !== null && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {list.error !== null && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && list.data === null && <LoadingState label="Loading accounts" />}

      {tab === "organizations" && organizations.data !== null && (
        <Card>
          {organizations.data.items.length === 0 ? <EmptyState title="No organizations" description="No organization matches these filters." /> : (
            <Table caption="Organizations" headers={["Organization", "Status", "Plan", "Employees", "Created", "Actions"]} minWidth="min-w-[860px]">
              {(organizations.data.items as readonly OrganizationSummary[]).map((o) => (
                <TableRow key={o.organizationId}>
                  <td className="px-4 py-3"><p className="font-medium text-ink">{o.companyName}</p><p className="text-xs text-slate-500">{o.organizationCode}</p></td>
                  <td className="px-4 py-3"><StatusBadge status={o.status} /></td>
                  <td className="px-4 py-3">{o.planName ?? "—"}</td>
                  <td className="px-4 py-3">{o.employeeCount}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(o.createdAt)}</td>
                  <td className="px-4 py-3"><div className="flex flex-wrap gap-2">
                    <Button variant="secondary" onClick={() => setViewId(o.organizationId)}>View</Button>
                    <Button variant={o.status === "active" ? "danger" : "primary"} onClick={() => setPending({ kind: "organization", id: o.organizationId, name: o.companyName, status: o.status })}>{o.status === "active" ? "Suspend" : "Activate"}</Button>
                  </div></td>
                </TableRow>
              ))}
            </Table>
          )}
          <Pager page={organizations.data.page} pageSize={organizations.data.pageSize} total={organizations.data.total} onPage={setPage} />
        </Card>
      )}

      {tab === "admins" && admins.data !== null && (
        <Card>
          {admins.data.items.length === 0 ? <EmptyState title="No company administrators" description="No administrator matches these filters." /> : (
            <Table caption="Company administrators" headers={["Administrator", "Organization", "Status", "Last sign-in", "Actions"]} minWidth="min-w-[820px]">
              {(admins.data.items as readonly CompanyAdminRow[]).map((a) => (
                <TableRow key={a.userId}>
                  <td className="px-4 py-3"><p className="font-medium text-ink">{a.fullName}</p><p className="text-xs text-slate-500">{a.email}</p></td>
                  <td className="px-4 py-3">{a.companyName}</td>
                  <td className="px-4 py-3"><StatusBadge status={a.status} /></td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(a.lastLoginAt)}</td>
                  <td className="px-4 py-3"><Button variant={a.status === "active" ? "danger" : "primary"} onClick={() => setPending({ kind: "admin", id: a.userId, name: a.fullName, status: a.status })}>{a.status === "active" ? "Suspend" : "Activate"}</Button></td>
                </TableRow>
              ))}
            </Table>
          )}
          <Pager page={admins.data.page} pageSize={admins.data.pageSize} total={admins.data.total} onPage={setPage} />
        </Card>
      )}

      <OrganizationDetailModal id={viewId} version={detailVersion} onClose={() => setViewId(null)}
        onSubscription={(mode, d) => { setSubDialog({ mode, organizationId: d.organizationId, companyName: d.companyName, subscription: d.subscription }); setViewId(null); }} />
      <CreateOrganizationDialog open={creating} onClose={() => setCreating(false)}
        onCreated={(c) => { setCreating(false); setCreated(c); setNotice(`Organization ${c.organizationCode} was created. The change was recorded in the audit log.`); organizations.reload(); admins.reload(); }} />
      <OrganizationCreatedDialog created={created} onDone={() => setCreated(null)} />
      <SubscriptionDialog state={subDialog} onClose={() => setSubDialog(null)}
        onSaved={(message, organizationId) => { setNotice(`${message} Recorded in the audit log.`); setDetailVersion((v) => v + 1); organizations.reload(); setViewId(organizationId); }} />
      <ReasonDialog open={pending !== null} danger={target === "suspended"} title={pending === null ? "" : `${target === "suspended" ? "Suspend" : "Activate"} ${pending.name}?`}
        description={target === "suspended" ? "Suspended accounts lose access. This is recorded in the audit log with your reason." : "The account regains access. This is recorded in the audit log with your reason."}
        confirmLabel={target === "suspended" ? "Suspend" : "Activate"} onConfirm={confirm} onClose={() => setPending(null)} />
    </>
  );
}

/**
 * The guard wraps the content component, so the data hooks (and therefore every platform API call) exist only for a signed-in Super Admin.
 * A tenant user who opens this URL is redirected without any request being sent with their token.
 */
export default function CompanyAccountsPage() {
  return (
    <SuperAdminPageGuard>
      <CompanyAccountsPageContent />
    </SuperAdminPageGuard>
  );
}
