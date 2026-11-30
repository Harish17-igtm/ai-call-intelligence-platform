"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { Notice, Pager, StatusBadge, useRemote } from "@/components/super-admin/kit";
import { draftFromLimits, emptyDraft, limitsFromDraft, LimitsFields, type LimitsDraft, type LimitsErrors } from "@/components/super-admin/limits-form";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { errorMessage, platformApi, type AiLimitRow } from "@/services/platform";

const PAGE_SIZE = 20;

function LimitsDialog({ row, onClose, onSaved }: { row: AiLimitRow | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [draft, setDraft] = useState<LimitsDraft>(emptyDraft());
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<LimitsErrors & { reason?: string }>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (row === null) return;
    setDraft(draftFromLimits(row.limits)); setReason(""); setErrors({}); setFailure(null); setBusy(false);
  }, [row]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (row === null) return;
    const limits = limitsFromDraft(draft);
    const next: LimitsErrors & { reason?: string } = "errors" in limits ? { ...limits.errors } : {};
    if (reason.trim() === "") next.reason = "Please enter a reason. It is recorded in the audit log.";
    if ("errors" in limits || Object.keys(next).length > 0) { setErrors(next); return; }
    setBusy(true); setFailure(null);
    try {
      await platformApi.updateLimits(row.organizationId, { ...limits.payload, reason: reason.trim() });
      onSaved(`Limits for ${row.companyName} were updated.`);
      onClose();
    } catch (e: unknown) { setFailure(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open={row !== null} title={`Limits for ${row?.companyName ?? ""}`} description="Leave a limit empty for unlimited. Changes apply to the organization's current subscription." onClose={busy ? () => undefined : onClose}>
      <form onSubmit={submit} className="grid gap-4" noValidate>
        <LimitsFields draft={draft} errors={errors} onChange={setDraft} />
        <Input label="Reason (required)" name="reason" value={reason} maxLength={500} error={errors.reason} autoComplete="off" onChange={(e) => setReason(e.target.value)} />
        {failure !== null && <p role="alert" className="text-sm text-red-700">{failure}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" loading={busy}>Save limits</Button></div>
      </form>
    </Modal>
  );
}

function AiLimitsPageContent() {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<AiLimitRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const limits = useRemote(JSON.stringify(["limits", page]), () => platformApi.aiLimits({ page, pageSize: PAGE_SIZE }));
  const data = limits.data;
  const unlimited = (n: number | null) => (n === null ? "unlimited" : String(n));
  return (
    <>
      <PageTitle title="AI Limits" description="Monthly AI processing and usage limits of each organization's current subscription." />
      <div className="mb-4"><Notice>These limits are stored and audited here. Two limits are enforced today: a company admin cannot create an employee beyond the employee limit, and an upload that would exceed the storage limit is refused. The other limits are not enforced yet, and AI usage is not counted yet, so the used figure reads Not tracked yet.</Notice></div>
      {notice !== null && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice} Recorded in the audit log.</p>}
      {limits.error !== null && <ErrorState message={limits.error} onRetry={limits.reload} />}
      {limits.loading && data === null && <LoadingState label="Loading limits" />}
      {data !== null && (
        <Card>
          {data.items.length === 0 ? <EmptyState title="No current subscriptions" description="Limits appear here once an organization has a current subscription." /> : (
            <Table caption="Subscription limits" headers={["Organization", "Plan", "Status", "AI analyses (used / limit)", "Employees", "Audio min", "Actions"]} minWidth="min-w-[980px]">
              {data.items.map((r) => (
                <TableRow key={r.organizationId}>
                  <td className="px-4 py-3 font-medium text-ink">{r.companyName}</td>
                  <td className="px-4 py-3">{r.planName}</td>
                  <td className="px-4 py-3"><StatusBadge status={r.subscriptionStatus} /></td>
                  <td className="px-4 py-3">{r.aiAnalysesUsedThisMonth ?? "Not tracked yet"} / {unlimited(r.limits.monthlyAiAnalyses)}</td>
                  <td className="px-4 py-3">{unlimited(r.limits.maxEmployees)}</td>
                  <td className="px-4 py-3">{unlimited(r.limits.monthlyAudioMinutes)}</td>
                  <td className="px-4 py-3"><Button variant="secondary" onClick={() => setEditing(r)}>Edit limits</Button></td>
                </TableRow>
              ))}
            </Table>
          )}
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </Card>
      )}
      <LimitsDialog row={editing} onClose={() => setEditing(null)} onSaved={(m) => { setNotice(m); limits.reload(); }} />
    </>
  );
}

/**
 * The guard wraps the content component, so the data hooks (and therefore every platform API call) exist only for a signed-in Super Admin.
 * A tenant user who opens this URL is redirected without any request being sent with their token.
 */
export default function AiLimitsPage() {
  return (
    <SuperAdminPageGuard>
      <AiLimitsPageContent />
    </SuperAdminPageGuard>
  );
}
