import type { HTMLAttributes, ReactNode } from "react";

export function Table({ headers, children, minWidth = "min-w-[700px]" }: { headers: string[]; children: ReactNode; minWidth?: string }) {
  return <div className="overflow-x-auto"><table className={`w-full ${minWidth} text-left text-sm`}><thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr>{headers.map((header, index) => <th key={`${header}-${index}`} className="px-5 py-3 font-semibold">{header || <span className="sr-only">Actions</span>}</th>)}</tr></thead><tbody className="divide-y divide-line">{children}</tbody></table></div>;
}

export function TableRow(props: HTMLAttributes<HTMLTableRowElement>) { return <tr className={`hover:bg-slate-50/70 ${props.className ?? ""}`} {...props} />; }
