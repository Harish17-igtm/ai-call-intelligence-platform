import type { InputHTMLAttributes, SelectHTMLAttributes } from "react";

/* A field's error text has role="alert", so a screen reader announces it as soon as it appears. */

export function Input({ label, error, className = "", id, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string }) {
  const fieldId = id ?? props.name;
  return <div className="grid gap-1.5"><label htmlFor={fieldId} className="text-sm font-medium text-slate-700">{label}</label><input id={fieldId} className={`min-h-11 rounded-lg border ${error ? "border-red-400" : "border-line"} bg-white px-3.5 text-sm text-ink placeholder:text-slate-500 focus:border-brand-600 focus:ring-brand-600 ${className}`} aria-invalid={Boolean(error)} aria-describedby={error ? `${fieldId}-error` : undefined} {...props} />{error && <p id={`${fieldId}-error`} role="alert" className="text-sm text-red-600">{error}</p>}</div>;
}

export function Select({ label, error, children, className = "", id, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; error?: string }) {
  const fieldId = id ?? props.name;
  return <div className="grid gap-1.5"><label htmlFor={fieldId} className="text-sm font-medium text-slate-700">{label}</label><select id={fieldId} className={`min-h-11 rounded-lg border ${error ? "border-red-400" : "border-line"} bg-white px-3.5 text-sm text-ink focus:border-brand-600 focus:ring-brand-600 ${className}`} aria-invalid={Boolean(error)} aria-describedby={error ? `${fieldId}-error` : undefined} {...props}>{children}</select>{error && <p id={`${fieldId}-error`} role="alert" className="text-sm text-red-600">{error}</p>}</div>;
}
