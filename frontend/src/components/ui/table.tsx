import type { HTMLAttributes, ReactNode } from "react";

/**
 * A data table. `caption` gives the table an accessible name (visually hidden, announced by screen
 * readers); every column header is marked scope="col" so cells are read with their column.
 */
export function Table({ headers, children, minWidth = "min-w-[700px]", caption }: { headers: string[]; children: ReactNode; minWidth?: string; caption?: string }) {
  return <div className="overflow-x-auto"><table className={`w-full ${minWidth} text-left text-sm`}>{caption && <caption className="sr-only">{caption}</caption>}<thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr>{headers.map((header, index) => <th key={`${header}-${index}`} scope="col" className="px-5 py-3 font-semibold">{header || <span className="sr-only">Actions</span>}</th>)}</tr></thead><tbody className="divide-y divide-line">{children}</tbody></table></div>;
}

export function TableRow(props: HTMLAttributes<HTMLTableRowElement>) { return <tr className={`hover:bg-slate-50/70 ${props.className ?? ""}`} {...props} />; }
