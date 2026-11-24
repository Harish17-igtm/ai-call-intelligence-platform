import type { ButtonHTMLAttributes } from "react";
import { LoaderCircle } from "lucide-react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger"; loading?: boolean };

export function Button({ variant = "primary", loading, className = "", children, disabled, ...props }: Props) {
  const styles = { primary: "bg-brand-600 text-white hover:bg-brand-700", secondary: "border border-line bg-white text-slate-700 hover:bg-slate-50", ghost: "text-slate-600 hover:bg-slate-100", danger: "bg-red-600 text-white hover:bg-red-700" };
  return <button className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${styles[variant]} disabled:cursor-not-allowed disabled:opacity-60 ${className}`} disabled={disabled || loading} {...props}>{loading && <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />}{children}</button>;
}
