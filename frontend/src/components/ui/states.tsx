import { AlertCircle, Inbox, LoaderCircle } from "lucide-react";

export function LoadingState({ label = "Loading" }: { label?: string }) { return <div role="status" className="flex items-center gap-2 py-8 text-sm text-slate-500"><LoaderCircle size={17} className="animate-spin" />{label}</div>; }
export function EmptyState({ title, description }: { title: string; description: string }) { return <div className="flex flex-col items-center px-5 py-12 text-center"><Inbox size={28} className="text-slate-400" /><h3 className="mt-3 font-semibold text-ink">{title}</h3><p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p></div>; }
export function ErrorState({ message }: { message: string }) { return <div role="alert" className="flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"><AlertCircle size={18} />{message}</div>; }
