import type { HTMLAttributes } from "react";

export function Card({ className = "", ...props }: HTMLAttributes<HTMLDivElement>) { return <section className={`rounded-xl border border-line bg-white shadow-soft ${className}`} {...props} />; }
export function PageTitle({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) { return <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div><h1 className="text-2xl font-bold tracking-tight text-ink">{title}</h1><p className="mt-1 text-sm text-slate-500">{description}</p></div>{action}</div>; }
