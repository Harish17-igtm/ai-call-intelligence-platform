"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { PasswordInput } from "@/components/ui/password-input";
import { errorMessage, platformApi, type CreatedOrganization, type OrganizationDetail, type PlanRow } from "@/services/platform";

/** Same policy as every other password in the system: at least 12 characters, at most 1024 bytes. */
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_BYTES = 1024;

const CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,49}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const today = (): string => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------------------------
// New organization with its first Company Admin
// ---------------------------------------------------------------------------------------------------------------------------
type CreateErrors = Partial<Record<"companyName" | "organizationCode" | "contactPerson" | "adminName" | "adminEmail" | "adminPassword" | "adminPasswordConfirm", string>>;

export function CreateOrganizationDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (created: CreatedOrganization) => void }) {
  const [companyName, setCompanyName] = useState(""); const [organizationCode, setOrganizationCode] = useState(""); const [contactPerson, setContactPerson] = useState("");
  const [adminName, setAdminName] = useState(""); const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState(""); const [adminPasswordConfirm, setAdminPasswordConfirm] = useState("");
  const [errors, setErrors] = useState<CreateErrors>({}); const [busy, setBusy] = useState(false); const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCompanyName(""); setOrganizationCode(""); setContactPerson(""); setAdminName(""); setAdminEmail(""); setAdminPassword(""); setAdminPasswordConfirm(""); setErrors({}); setFailure(null); setBusy(false);
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const found: CreateErrors = {};
    if (companyName.trim() === "" || companyName.trim().length > 150) found.companyName = "Enter the company name (up to 150 characters).";
    if (!CODE.test(organizationCode.trim())) found.organizationCode = "Use 3–50 letters, numbers, - or _, starting with a letter or number.";
    if (contactPerson.trim().length > 150) found.contactPerson = "Use at most 150 characters.";
    if (adminName.trim() === "" || adminName.trim().length > 150) found.adminName = "Enter the administrator's full name.";
    if (!EMAIL.test(adminEmail.trim()) || adminEmail.trim().length > 255) found.adminEmail = "Enter a valid email address.";
    // The password is checked exactly as typed (never trimmed).
    if (adminPassword.length < MIN_PASSWORD_LENGTH) found.adminPassword = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
    else if (new TextEncoder().encode(adminPassword).length > MAX_PASSWORD_BYTES) found.adminPassword = "That password is too long.";
    if (adminPasswordConfirm !== adminPassword) found.adminPasswordConfirm = "The two passwords do not match.";
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true); setFailure(null);
    try {
      const created = await platformApi.createOrganization({
        companyName: companyName.trim(), organizationCode: organizationCode.trim(), contactPerson: contactPerson.trim() === "" ? null : contactPerson.trim(),
        admin: { fullName: adminName.trim(), email: adminEmail.trim(), password: adminPassword },
      });
      setAdminPassword(""); setAdminPasswordConfirm("");   // the password does not stay in the form state once it has been sent
      onCreated(created);
    } catch (e: unknown) { setFailure(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} title="New organization" description="Creates the organization and its first company administrator. The system generates the organization ID; you choose the administrator's permanent password." onClose={busy ? () => undefined : onClose}>
      <form onSubmit={submit} className="grid gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Company name" name="companyName" value={companyName} maxLength={150} error={errors.companyName} autoComplete="off" onChange={(e) => setCompanyName(e.target.value)} />
          <Input label="Organization code" name="organizationCode" value={organizationCode} maxLength={50} error={errors.organizationCode} autoComplete="off" onChange={(e) => setOrganizationCode(e.target.value)} />
        </div>
        <Input label="Contact person (optional)" name="contactPerson" value={contactPerson} maxLength={150} error={errors.contactPerson} autoComplete="off" onChange={(e) => setContactPerson(e.target.value)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Administrator full name" name="adminName" value={adminName} maxLength={150} error={errors.adminName} autoComplete="off" onChange={(e) => setAdminName(e.target.value)} />
          <Input label="Administrator email" name="adminEmail" type="email" value={adminEmail} maxLength={255} error={errors.adminEmail} autoComplete="off" onChange={(e) => setAdminEmail(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <PasswordInput id="adminPassword" name="adminPassword" label="Administrator password" autoComplete="new-password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} />
            {errors.adminPassword !== undefined && <p role="alert" className="mt-1 text-xs text-red-700">{errors.adminPassword}</p>}
          </div>
          <div>
            <PasswordInput id="adminPasswordConfirm" name="adminPasswordConfirm" label="Confirm administrator password" autoComplete="new-password" value={adminPasswordConfirm} onChange={(e) => setAdminPasswordConfirm(e.target.value)} />
            {errors.adminPasswordConfirm !== undefined && <p role="alert" className="mt-1 text-xs text-red-700">{errors.adminPasswordConfirm}</p>}
          </div>
        </div>
        <p className="text-xs text-slate-500">This is the administrator&apos;s permanent password (at least {MIN_PASSWORD_LENGTH} characters). It is stored only as a secure hash and cannot be shown again.</p>
        {failure !== null && <p role="alert" className="text-sm text-red-700">{failure}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" loading={busy}>Create organization</Button></div>
      </form>
    </Modal>
  );
}

/**
 * Confirmation after an organization was created. It shows NO password: the Super Admin typed it, only its hash is stored, and the API
 * never returns it.
 */
export function OrganizationCreatedDialog({ created, onDone }: { created: CreatedOrganization | null; onDone: () => void }) {
  return (
    <Modal open={created !== null} title="Organization created" description="The administrator can sign in now with the password you entered." onClose={onDone}>
      {created !== null && (
        <div className="space-y-4 text-sm">
          <dl className="grid gap-2 sm:grid-cols-[10rem_1fr]">
            <dt className="text-slate-500">Company</dt><dd>{created.companyName}</dd>
            <dt className="text-slate-500">Organization code</dt><dd className="font-mono">{created.organizationCode}</dd>
            <dt className="text-slate-500">Administrator</dt><dd>{created.admin.fullName} ({created.admin.email})</dd>
          </dl>
          <p className="text-slate-600">The administrator signs in with the organization code and this email address, using the password you entered. The password is not stored anywhere and cannot be shown again, so keep a safe record of it.</p>
          <div className="flex justify-end"><Button type="button" onClick={onDone}>Done</Button></div>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------
// Subscription: assign a plan, renew, cancel
// ---------------------------------------------------------------------------------------------------------------------------
export type SubscriptionDialogState = { readonly mode: "assign" | "renew" | "cancel"; readonly organizationId: string; readonly companyName: string; readonly subscription: OrganizationDetail["subscription"] } | null;

export function SubscriptionDialog({ state, onClose, onSaved }: { state: SubscriptionDialogState; onClose: () => void; onSaved: (message: string, organizationId: string) => void }) {
  const [plans, setPlans] = useState<readonly PlanRow[] | null>(null);
  const [planId, setPlanId] = useState(""); const [startDate, setStartDate] = useState(today()); const [endDate, setEndDate] = useState(""); const [status, setStatus] = useState<"trial" | "active">("active");
  const [renewalDate, setRenewalDate] = useState(""); const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false); const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (state === null) return;
    setErrors({}); setFailure(null); setBusy(false); setReason(""); setRenewalDate(state.subscription?.renewalDate ?? ""); setEndDate(state.mode === "renew" ? state.subscription?.endDate ?? "" : "");
    setStartDate(today()); setStatus("active");
    if (state.mode !== "assign") return;
    let live = true;
    setPlans(null); setPlanId("");
    platformApi.plans().then((list) => { if (live) { const active = list.filter((p) => p.status === "active"); setPlans(active); setPlanId(active[0]?.planId ?? ""); } },
      (e: unknown) => { if (live) { setPlans([]); setFailure(errorMessage(e)); } });
    return () => { live = false; };
  }, [state]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (state === null) return;
    const found: Record<string, string> = {};
    if (state.mode === "assign") {
      if (planId === "") found.planId = "Choose a plan.";
      if (!DATE.test(startDate)) found.startDate = "Choose a start date.";
      if (endDate !== "" && (!DATE.test(endDate) || endDate < startDate)) found.endDate = "The end date must be on or after the start date.";
    } else {
      if (state.mode === "renew") {
        if (!DATE.test(endDate)) found.endDate = "Choose the new end date.";
        else if (state.subscription !== null && state.subscription.startDate !== null && endDate < state.subscription.startDate) found.endDate = "The end date cannot be before the start date.";
        if (renewalDate !== "" && !DATE.test(renewalDate)) found.renewalDate = "Choose a valid renewal date.";
      }
      if (reason.trim() === "") found.reason = "Please enter a reason. It is recorded in the audit log.";
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true); setFailure(null);
    try {
      if (state.mode === "assign") {
        await platformApi.assignSubscription(state.organizationId, { planId, startDate, endDate: endDate === "" ? null : endDate, status });
        onSaved(`A plan was assigned to ${state.companyName}.`, state.organizationId);
      } else if (state.mode === "renew") {
        await platformApi.updateSubscription(state.organizationId, { endDate, ...(renewalDate !== "" ? { renewalDate } : {}), reason: reason.trim() });
        onSaved(`The subscription of ${state.companyName} was renewed.`, state.organizationId);
      } else {
        await platformApi.updateSubscription(state.organizationId, { status: "cancelled", reason: reason.trim() });
        onSaved(`The subscription of ${state.companyName} was cancelled.`, state.organizationId);
      }
      onClose();
    } catch (e: unknown) { setFailure(errorMessage(e)); } finally { setBusy(false); }
  }

  const title = state === null ? "" : state.mode === "assign" ? `Assign a plan to ${state.companyName}` : state.mode === "renew" ? `Renew the subscription of ${state.companyName}` : `Cancel the subscription of ${state.companyName}?`;
  const description = state?.mode === "assign" ? "The plan's limits are copied into the subscription. Billing is out of scope."
    : state?.mode === "renew" ? "Change the end date (and optionally the renewal date)." : "Tenant access stops at once. The organization and its data are kept; a new plan can be assigned later.";
  return (
    <Modal open={state !== null} title={title} description={description} onClose={busy ? () => undefined : onClose}>
      {state !== null && (
        <form onSubmit={submit} className="grid gap-4" noValidate>
          {state.mode === "assign" && (
            <>
              {plans === null ? <p role="status" className="text-sm text-slate-500">Loading plans</p> : plans.length === 0 ? <p className="text-sm text-slate-600">There is no active plan to assign. Create one on the Subscription Plans page first.</p> : (
                <Select label="Plan" name="planId" value={planId} error={errors.planId} onChange={(e) => setPlanId(e.target.value)}>
                  {plans.map((p) => <option key={p.planId} value={p.planId}>{p.planName} ({p.planCode})</option>)}
                </Select>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label="Start date" name="startDate" type="date" value={startDate} error={errors.startDate} onChange={(e) => setStartDate(e.target.value)} />
                <Input label="End date (optional)" name="endDate" type="date" value={endDate} error={errors.endDate} onChange={(e) => setEndDate(e.target.value)} />
              </div>
              <Select label="Status" name="status" value={status} onChange={(e) => setStatus(e.target.value === "trial" ? "trial" : "active")}><option value="active">active</option><option value="trial">trial</option></Select>
            </>
          )}
          {state.mode === "renew" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label="New end date" name="endDate" type="date" value={endDate} error={errors.endDate} onChange={(e) => setEndDate(e.target.value)} />
              <Input label="Renewal date (optional)" name="renewalDate" type="date" value={renewalDate} error={errors.renewalDate} onChange={(e) => setRenewalDate(e.target.value)} />
            </div>
          )}
          {state.mode !== "assign" && <Input label="Reason (required)" name="reason" value={reason} maxLength={500} error={errors.reason} autoComplete="off" onChange={(e) => setReason(e.target.value)} />}
          {failure !== null && <p role="alert" className="text-sm text-red-700">{failure}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Close</Button>
            <Button type="submit" variant={state.mode === "cancel" ? "danger" : "primary"} loading={busy} disabled={state.mode === "assign" && (plans === null || plans.length === 0)}>
              {state.mode === "assign" ? "Assign plan" : state.mode === "renew" ? "Save renewal" : "Cancel subscription"}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
