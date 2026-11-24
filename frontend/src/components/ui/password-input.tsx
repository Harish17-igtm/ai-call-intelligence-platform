"use client";

import { useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";

export function PasswordInput({ label = "Password", id = "password", ...props }: InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
  const [visible, setVisible] = useState(false);
  return <div className="grid gap-1.5"><label htmlFor={id} className="text-sm font-medium text-slate-700">{label}</label><div className="relative"><input {...props} id={id} type={visible ? "text" : "password"} className={`min-h-11 w-full rounded-lg border border-line bg-white px-3.5 pr-12 text-sm focus:border-brand-600 focus:ring-brand-600 ${props.className ?? ""}`} /><button type="button" aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} onClick={() => setVisible((current) => !current)} className="absolute inset-y-0 right-0 grid w-11 place-items-center text-slate-500">{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></div>;
}
