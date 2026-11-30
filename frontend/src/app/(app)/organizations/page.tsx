"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Plus, Search } from "lucide-react";
import { organizations as mockOrganizations } from "@/mocks/data";
import type { Organization } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { ConfirmationDialog, Modal } from "@/components/ui/modal";
import { LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { useSession } from "@/services/auth";

export default function OrganizationsPage() {
  const session = useSession();
  const router = useRouter();
  const roleCode = session?.user.roleCode ?? "";
  const [items] = useState(mockOrganizations);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("All statuses");
  const [form, setForm] = useState(false);
  const [editing, setEditing] = useState<Organization | null>(null);
  const [selected, setSelected] = useState<Organization | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  const filtered = useMemo(() => items.filter((org) => `${org.name} ${org.code}`.toLowerCase().includes(query.toLowerCase()) && (status === "All statuses" || org.status === status)), [items, query, status]);

  useEffect(() => {
    if (session !== null && roleCode !== "SUPER_ADMIN") {
      router.replace("/dashboard");
    }
  }, [roleCode, router, session]);

  if (roleCode !== "SUPER_ADMIN") {
    return <LoadingState label={session === null ? "Redirecting to sign in" : "Redirecting to dashboard"} />;
  }

  function closeForm() { setForm(false); setEditing(null); setPreviewed(false); setConfirmClose(false); }
  return <><PageTitle title="Organizations" description="Review organizations and their account status." action={<Button onClick={() => { setEditing(null); setPreviewed(false); setForm(true); }}><Plus size={17} /> Add organization</Button>} />
    <div role="status" className="mb-5 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-900">
      Preview only: the organizations shown here are sample data. Create and edit actions are not saved; platform API integration is pending.
    </div>
    <Card className="overflow-hidden"><div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row"><label className="relative flex-1"><span className="sr-only">Search organizations</span><Search size={17} className="absolute left-3 top-3 text-slate-400" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search organizations" className="min-h-10 w-full rounded-lg border-line pl-9 text-sm" /></label><select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="min-h-10 rounded-lg border-line text-sm"><option>All statuses</option><option>Active</option><option>Inactive</option></select></div>
    <Table headers={["Organization", "Code", "Employees", "Created", "Status", ""]}>{filtered.map((org) => <TableRow key={org.id}><td className="px-5 py-4"><div className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-600"><Building2 size={17} /></span><div><p className="font-semibold text-slate-800">{org.name}</p><p className="mt-0.5 text-xs text-slate-500">{org.id}</p></div></div></td><td className="px-5 py-4 text-slate-600">{org.code}</td><td className="px-5 py-4 text-slate-600">{org.employees}</td><td className="px-5 py-4 text-slate-600">{org.createdAt}</td><td className="px-5 py-4"><Badge tone={org.status === "Active" ? "green" : "neutral"}>{org.status}</Badge></td><td className="px-5 py-4"><button onClick={() => setSelected(org)} className="font-semibold text-brand-700">View / edit</button></td></TableRow>)}</Table>{filtered.length === 0 && <p className="p-8 text-center text-sm text-slate-500">No organizations match those filters.</p>}<div className="border-t border-line px-5 py-3 text-xs text-slate-500">{filtered.length} organizations · Mock data</div></Card>
    <Modal open={form} title={editing ? "Edit organization" : "Create organization"} description="Enter organization details. This form is a non-persistent UI preview." onClose={() => setConfirmClose(true)}><form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); setPreviewed(true); }}><Input label="Organization name" name="name" required defaultValue={editing?.name} placeholder="Company name" /><Input label="Organization code" name="code" required defaultValue={editing?.code} placeholder="Unique organization code" /><Select label="Status" name="status" defaultValue={editing?.status ?? "Active"}><option>Active</option><option>Inactive</option></Select>{previewed && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-800">Form preview validated. No organization data was saved.</p>}<div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setConfirmClose(true)}>Cancel</Button><Button type="submit">Preview form</Button></div></form></Modal>
    <Modal open={Boolean(selected)} title={selected?.name ?? "Organization"} description="Organization details · mock data" onClose={() => setSelected(null)}>{selected && <><dl className="grid gap-4 text-sm sm:grid-cols-2">{[["Organization ID", selected.id], ["Organization code", selected.code], ["Employees", String(selected.employees)], ["Created", selected.createdAt]].map(([key, value]) => <div key={key}><dt className="text-slate-500">{key}</dt><dd className="mt-1 font-medium text-slate-800">{value}</dd></div>)}</dl><div className="mt-5 flex items-center justify-between"><Badge tone={selected.status === "Active" ? "green" : "neutral"}>{selected.status}</Badge><Button variant="secondary" onClick={() => { setEditing(selected); setSelected(null); setForm(true); }}>Edit details</Button></div></>}</Modal>
    <ConfirmationDialog open={confirmClose} title="Discard form preview?" message="Closing will clear the fields in this preview." confirmLabel="Discard" onCancel={() => setConfirmClose(false)} onConfirm={closeForm} />
  </>;
}
