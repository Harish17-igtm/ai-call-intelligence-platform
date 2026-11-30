"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { Notice, StatusBadge, useRemote } from "@/components/super-admin/kit";
import { describeLimits, draftFromLimits, emptyDraft, limitsFromDraft, LimitsFields, type LimitsDraft, type LimitsErrors } from "@/components/super-admin/limits-form";
import { SuperAdminPageGuard } from "@/components/super-admin/placeholder-page";
import { errorMessage, platformApi, type PlanRow } from "@/services/platform";

type Editing = { readonly mode: "create" } | { readonly mode: "edit"; readonly plan: PlanRow } | null;

function PlanDialog({ editing, onClose, onSaved }: { editing: Editing; onClose: () => void; onSaved: (message: string) => void }) {
  const [code, setCode] = useState(""); const [name, setName] = useState(""); const [description, setDescription] = useState("");
  const [status, setStatus] = useState("active"); const [draft, setDraft] = useState<LimitsDraft>(emptyDraft());
  const [errors, setErrors] = useState<LimitsErrors & { code?: string; name?: string }>({});
  const [busy, setBusy] = useState(false); const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (editing === null) return;
    setErrors({}); setFailure(null); setBusy(false);
    if (editing.mode === "edit") { setCode(editing.plan.planCode); setName(editing.plan.planName); setDescription(editing.plan.description ?? ""); setStatus(editing.plan.status); setDraft(draftFromLimits(editing.plan.limits)); }
    else { setCode(""); setName(""); setDescription(""); setStatus("active"); setDraft(emptyDraft()); }
  }, [editing]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (editing === null) return;
    const next: LimitsErrors & { code?: string; name?: string } = {};
    if (editing.mode === "create" && !/^[A-Za-z0-9_-]{1,50}$/.test(code.trim())) next.code = "Use 1–50 letters, numbers, - or _.";
    if (name.trim() === "" || name.trim().length > 100) next.name = "Enter a name of up to 100 characters.";
    const limits = limitsFromDraft(draft);
    if ("errors" in limits) Object.assign(next, limits.errors);
    if (Object.keys(next).length > 0 || "errors" in limits) { setErrors(next); return; }
    setBusy(true); setFailure(null);
    try {
      const body = { planName: name.trim(), description: description.trim() === "" ? null : description.trim(), status, ...limits.payload };
      if (editing.mode === "create") await platformApi.createPlan({ planCode: code.trim(), ...body });
      else await platformApi.updatePlan(editing.plan.planId, body);
      onSaved(editing.mode === "create" ? `Plan ${code.trim()} created.` : `Plan ${editing.plan.planCode} updated.`);
      onClose();
    } catch (e: unknown) { setFailure(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open={editing !== null} title={editing?.mode === "edit" ? `Edit plan ${editing.plan.planCode}` : "New subscription plan"} description="Leave a limit empty for unlimited." onClose={busy ? () => undefined : onClose}>
      <form onSubmit={submit} className="grid gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Plan code" name="planCode" value={code} disabled={editing?.mode === "edit"} error={errors.code} onChange={(e) => setCode(e.target.value)} />
          <Input label="Plan name" name="planName" value={name} error={errors.name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Input label="Description" name="description" value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        <Select label="Status" name="status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">active</option><option value="retired">retired</option></Select>
        <LimitsFields draft={draft} errors={errors} onChange={setDraft} />
        {failure !== null && <p role="alert" className="text-sm text-red-700">{failure}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" loading={busy}>{editing?.mode === "edit" ? "Save changes" : "Create plan"}</Button></div>
      </form>
    </Modal>
  );
}

function SubscriptionPlansPageContent() {
  const plans = useRemote("plans", () => platformApi.plans());
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <>
      <PageTitle title="Subscription Plans" description="The plans organizations can be placed on, and their limits." action={<Button onClick={() => setEditing({ mode: "create" })}>New plan</Button>} />
      <div className="mb-4"><Notice>Assigning a plan to an organization is not available in this release. Billing is out of scope: plans only define limits. Retire a plan to stop offering it; changes are recorded in the audit log.</Notice></div>
      {notice !== null && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {plans.error !== null && <ErrorState message={plans.error} onRetry={plans.reload} />}
      {plans.loading && plans.data === null && <LoadingState label="Loading plans" />}
      {plans.data !== null && (
        <Card>
          {plans.data.length === 0 ? <EmptyState title="No plans yet" description="Create the first plan to define subscription limits." /> : (
            <Table caption="Subscription plans" headers={["Plan", "Status", "Limits", "Organizations", "Actions"]} minWidth="min-w-[900px]">
              {plans.data.map((p) => (
                <TableRow key={p.planId}>
                  <td className="px-4 py-3"><p className="font-medium text-ink">{p.planName}</p><p className="text-xs text-slate-500">{p.planCode}</p></td>
                  <td className="px-4 py-3"><StatusBadge status={p.status} /></td>
                  <td className="px-4 py-3 text-slate-600">{describeLimits(p.limits)}</td>
                  <td className="px-4 py-3">{p.organizationsUsing ?? 0}</td>
                  <td className="px-4 py-3"><Button variant="secondary" onClick={() => setEditing({ mode: "edit", plan: p })}>Edit</Button></td>
                </TableRow>
              ))}
            </Table>
          )}
        </Card>
      )}
      <PlanDialog editing={editing} onClose={() => setEditing(null)} onSaved={(m) => { setNotice(`${m} Recorded in the audit log.`); plans.reload(); }} />
    </>
  );
}

/**
 * The guard wraps the content component, so the data hooks (and therefore every platform API call) exist only for a signed-in Super Admin.
 * A tenant user who opens this URL is redirected without any request being sent with their token.
 */
export default function SubscriptionPlansPage() {
  return (
    <SuperAdminPageGuard>
      <SubscriptionPlansPageContent />
    </SuperAdminPageGuard>
  );
}
