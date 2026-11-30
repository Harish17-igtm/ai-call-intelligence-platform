"use client";

import { useState } from "react";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { Pager, useRemote } from "@/components/super-admin/kit";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { formatDate, platformApi } from "@/services/platform";

const PAGE_SIZE = 25;
const ACTIONS: readonly (readonly [string, string])[] = [
  ["", "All actions"], ["platform.organization", "Organization changes"], ["platform.company_admin", "Company admin changes"],
  ["platform.subscription_plan", "Subscription plan changes"], ["platform.subscription_limits", "Subscription limit changes"],
  ["recording", "Recording access"],
];
const ORG_ID = /^[A-Za-z0-9_-]{1,50}$/;

function AuditLogsPageContent() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const [organizationInput, setOrganizationInput] = useState("");
  const organizationId = ORG_ID.test(organizationInput.trim()) ? organizationInput.trim() : undefined;
  const invalidOrg = organizationInput.trim() !== "" && organizationId === undefined;
  const logs = useRemote(JSON.stringify([page, action, organizationId]), () => platformApi.auditLogs({ page, pageSize: PAGE_SIZE, action: action || undefined, organizationId }));
  const data = logs.data;
  return (
    <>
      <PageTitle title="Audit Logs" description="An append-only history of security-relevant events. Entries can never be edited or deleted." />
      <Card className="mb-5 grid gap-4 p-4 sm:grid-cols-2">
        <Select label="Action" name="action" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
          {ACTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Input label="Organization id" name="organizationId" value={organizationInput} placeholder="Leave empty for all" error={invalidOrg ? "Use letters, numbers, - or _ only." : undefined}
          onChange={(e) => { setOrganizationInput(e.target.value); setPage(1); }} />
      </Card>
      {logs.error !== null && <ErrorState message={logs.error} onRetry={logs.reload} />}
      {logs.loading && data === null && <LoadingState label="Loading audit logs" />}
      {data !== null && (
        <Card>
          {data.items.length === 0 ? (
            <EmptyState title="No audit entries" description="No events match these filters." />
          ) : (
            <Table caption="Audit log entries" headers={["When", "Action", "Actor", "Organization", "Target", "Description"]} minWidth="min-w-[900px]">
              {data.items.map((row) => (
                <TableRow key={row.auditLogId}>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(row.createdAt)}</td>
                  <td className="px-4 py-3 font-mono text-xs">{row.action}</td>
                  <td className="px-4 py-3">{row.actorType === "system" ? "System" : row.actorName ?? `User ${row.userId ?? ""}`}</td>
                  <td className="px-4 py-3">{row.organizationId ?? "Platform"}</td>
                  <td className="px-4 py-3">{row.entityType === null ? "—" : `${row.entityType} ${row.entityId ?? ""}`}</td>
                  <td className="px-4 py-3 text-slate-600">{row.description ?? "—"}</td>
                </TableRow>
              ))}
            </Table>
          )}
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </Card>
      )}
    </>
  );
}

/**
 * The guard wraps the content component, so the data hooks (and therefore every platform API call) exist only for a signed-in Super Admin.
 * A tenant user who opens this URL is redirected without any request being sent with their token.
 */
export default function AuditLogsPage() {
  return (
    <SuperAdminPageGuard>
      <AuditLogsPageContent />
    </SuperAdminPageGuard>
  );
}
