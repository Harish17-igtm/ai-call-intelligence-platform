import Link from "next/link";
import { ArrowUpRight, AudioLines, CheckCircle2, Clock3, Headphones, Users } from "lucide-react";
import { Card, PageTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { recordings } from "@/mocks/data";

const stats = [
  { label: "Total employees", value: "42", detail: "Across active teams", icon: Users, color: "text-blue-700 bg-blue-50" },
  { label: "Calls uploaded", value: "186", detail: "This month", icon: Headphones, color: "text-violet-700 bg-violet-50" },
  { label: "Calls analysed", value: "159", detail: "85% of uploaded calls", icon: CheckCircle2, color: "text-emerald-700 bg-emerald-50" },
  { label: "Awaiting processing", value: "27", detail: "Across the queue", icon: Clock3, color: "text-amber-700 bg-amber-50" },
];

export default function DashboardPage() {
  return <><PageTitle title="Dashboard" description="An overview of call activity and team performance." action={<Badge tone="blue">Mock data preview</Badge>} />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{stats.map(({ label, value, detail, icon: Icon, color }) => <Card key={label} className="p-5"><div className="flex items-start justify-between"><div><p className="text-sm text-slate-500">{label}</p><p className="mt-2 text-3xl font-bold tracking-tight text-ink">{value}</p></div><span className={`grid h-10 w-10 place-items-center rounded-lg ${color}`}><Icon size={19} /></span></div><p className="mt-3 text-xs text-slate-500">{detail}</p></Card>)}</div>
    <div className="mt-6 grid gap-5 xl:grid-cols-[1.6fr_1fr]"><Card className="overflow-hidden"><div className="flex items-center justify-between border-b border-line px-5 py-4"><div><h2 className="font-semibold">Recent recordings</h2><p className="mt-1 text-xs text-slate-500">Latest activity · mock data</p></div><Link href="/recordings" className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700">View all <ArrowUpRight size={15} /></Link></div><div className="divide-y divide-line">{recordings.slice(0, 3).map((recording) => <div key={recording.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"><div className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-600"><AudioLines size={17} /></span><div><p className="text-sm font-medium">{recording.customer}</p><p className="mt-1 text-xs text-slate-500">{recording.employee} · {recording.date}</p></div></div><Status status={recording.processing} /></div>)}</div></Card>
    <Card className="p-5"><h2 className="font-semibold">Workspace</h2><p className="mt-1 text-sm text-slate-500">Demo organization summary</p><dl className="mt-5 space-y-4 text-sm"><div className="flex justify-between"><dt className="text-slate-500">Organization</dt><dd className="font-medium">Durozen Technologies</dd></div><div className="flex justify-between"><dt className="text-slate-500">Active employees</dt><dd className="font-medium">42</dd></div><div className="flex justify-between"><dt className="text-slate-500">Calls requiring review</dt><dd className="font-medium">8</dd></div></dl><div className="mt-5 rounded-lg border border-blue-100 bg-blue-50/70 p-3 text-xs leading-5 text-blue-900">Statistics and access depend on your role and organization policy. These figures are illustrative mock data.</div></Card></div>
  </>;
}

function Status({ status }: { status: string }) { const tone = status === "Completed" ? "green" : status === "Failed" ? "red" : "amber"; return <Badge tone={tone}>{status}</Badge>; }
