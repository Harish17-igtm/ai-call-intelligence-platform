"use client";

import { useState } from "react";
import { Card, PageTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { Pager, StatusBadge, useRemote } from "@/components/super-admin/kit";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { describeAudioMinutes, formatBytes, platformApi } from "@/services/platform";

const PAGE_SIZE = 25;
const currentMonth = (): string => new Date().toISOString().slice(0, 7);

function OrganizationUsagePageContent() {
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState(currentMonth());
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const usage = useRemote(JSON.stringify([page, valid ? month : null]), () => platformApi.usage({ page, pageSize: PAGE_SIZE, month: valid ? month : undefined }));
  const data = usage.data;
  return (
    <>
      <PageTitle title="Organization Usage" description="Recordings and audio minutes per organization for the chosen month, and current storage. Audio minutes are the measured recording lengths, the same figure as Platform Analytics; recordings without a known length are not counted and are shown as a note. AI analyses are not tracked yet." />
      <Card className="mb-5 max-w-xs p-4">
        <Input label="Month" name="month" type="month" value={month} error={valid ? undefined : "Choose a month."} onChange={(e) => { setMonth(e.target.value); setPage(1); }} />
      </Card>
      {usage.error !== null && <ErrorState message={usage.error} onRetry={usage.reload} />}
      {usage.loading && data === null && <LoadingState label="Loading usage" />}
      {data !== null && (
        <Card>
          {data.items.length === 0 ? (
            <EmptyState title="No organizations" description="There is nothing to report yet." />
          ) : (
            <Table caption={`Usage for ${data.month}`} headers={["Organization", "Status", "Employees", "Storage", "Recordings", "Audio minutes", "AI analyses"]} minWidth="min-w-[860px]">
              {data.items.map((row) => (
                <TableRow key={row.organizationId}>
                  <td className="px-4 py-3 font-medium text-ink">{row.companyName}</td>
                  <td className="px-4 py-3"><StatusBadge status={row.status} /></td>
                  <td className="px-4 py-3">{row.employees}</td>
                  <td className="px-4 py-3">{formatBytes(row.storageBytes)}</td>
                  <td className="px-4 py-3">{row.recordingsInMonth}</td>
                  <td className="px-4 py-3">{describeAudioMinutes(row.audioMinutes, row.recordingsWithoutDuration)}</td>
                  <td className="px-4 py-3">{row.aiAnalyses ?? <span className="text-slate-500">Not tracked yet</span>}</td>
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
export default function OrganizationUsagePage() {
  return (
    <SuperAdminPageGuard>
      <OrganizationUsagePageContent />
    </SuperAdminPageGuard>
  );
}
