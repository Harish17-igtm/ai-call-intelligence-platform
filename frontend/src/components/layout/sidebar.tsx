"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { Building2, Headphones, LayoutDashboard, Users, X } from "lucide-react";

const items = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/organizations", label: "Organizations", icon: Building2 },
  { href: "/employees", label: "Employees", icon: Users },
  { href: "/recordings", label: "Recordings", icon: Headphones },
];

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  return <><button aria-label="Close navigation" onClick={onClose} className={`fixed inset-0 z-30 bg-slate-950/40 md:hidden ${open ? "block" : "hidden"}`} /><aside className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-white transition-transform md:translate-x-0 ${open ? "translate-x-0" : "-translate-x-full"}`}>
    <div className="flex h-[72px] items-center justify-between border-b border-line px-5"><Link href="/dashboard" className="flex items-center gap-3"><Image src="/logo.svg" alt="" width={36} height={36} priority /><span className="text-sm font-bold leading-tight text-ink">Call Intelligence<span className="block text-xs font-medium text-slate-400">DUROZEN TECHNOLOGIES</span></span></Link><button className="rounded p-2 text-slate-500 md:hidden" aria-label="Close menu" onClick={onClose}><X size={18} /></button></div>
    <nav aria-label="Main navigation" className="flex-1 space-y-1 px-3 py-5">{items.map(({ href, label, icon: Icon }) => { const active = pathname === href || (href === "/recordings" && pathname.startsWith("/recordings")); return <Link key={href} href={href} onClick={onClose} aria-current={active ? "page" : undefined} className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium ${active ? "bg-brand-50 text-brand-700" : "text-slate-600 hover:bg-slate-50"}`}><Icon size={18} />{label}</Link>; })}</nav>
    <div className="border-t border-line p-4"><div className="rounded-lg bg-slate-50 p-3"><p className="text-xs font-semibold text-slate-700">Prototype interface</p><p className="mt-1 text-xs leading-5 text-slate-500">Navigation is a UI preview. Access is enforced by the backend.</p></div></div>
  </aside></>;
}
