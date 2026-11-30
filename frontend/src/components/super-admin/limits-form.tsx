"use client";

import { Input } from "@/components/ui/field";
import type { Limits } from "@/services/platform";

/** Editable text drafts of the six limits. An empty field means "unlimited" (the database stores NULL). */
export interface LimitsDraft {
  maxEmployees: string; monthlyAudioMinutes: string; storageLimitGb: string; monthlyAiAnalyses: string; monthlyReports: string; retentionDays: string;
}
export type LimitsErrors = Partial<Record<keyof LimitsDraft, string>>;

const GB = 1024 ** 3;
const MAX_INT = 2_000_000_000;

export const emptyDraft = (): LimitsDraft => ({ maxEmployees: "", monthlyAudioMinutes: "", storageLimitGb: "", monthlyAiAnalyses: "", monthlyReports: "", retentionDays: "" });

export function draftFromLimits(l: Limits): LimitsDraft {
  const text = (v: number | null) => (v === null ? "" : String(v));
  return {
    maxEmployees: text(l.maxEmployees), monthlyAudioMinutes: text(l.monthlyAudioMinutes), monthlyAiAnalyses: text(l.monthlyAiAnalyses),
    monthlyReports: text(l.monthlyReports), retentionDays: text(l.retentionDays),
    storageLimitGb: l.storageLimitBytes === null ? "" : String(Math.round((Number(l.storageLimitBytes) / GB) * 1000) / 1000),
  };
}

/** Converts the drafts to the API payload, or returns field errors. Whole numbers only; retention is at least 1 day. */
export function limitsFromDraft(d: LimitsDraft): { payload: Record<string, number | null> } | { errors: LimitsErrors } {
  const errors: LimitsErrors = {};
  const int = (key: keyof LimitsDraft, min: number): number | null => {
    const raw = d[key].trim();
    if (raw === "") return null;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > MAX_INT) { errors[key] = min === 1 ? "Enter a whole number of at least 1, or leave empty for unlimited." : "Enter a whole number (0 or more), or leave empty for unlimited."; return null; }
    return n;
  };
  const storage = ((): number | null => {
    const raw = d.storageLimitGb.trim();
    if (raw === "") return null;
    const gb = Number(raw);
    const bytes = Math.round(gb * GB);
    if (!/^\d+(\.\d{1,3})?$/.test(raw) || !Number.isFinite(gb) || !Number.isSafeInteger(bytes)) { errors.storageLimitGb = "Enter gigabytes (up to 3 decimals), or leave empty for unlimited."; return null; }
    return bytes;
  })();
  const payload = {
    maxEmployees: int("maxEmployees", 0), monthlyAudioMinutes: int("monthlyAudioMinutes", 0), storageLimitBytes: storage,
    monthlyAiAnalyses: int("monthlyAiAnalyses", 0), monthlyReports: int("monthlyReports", 0), retentionDays: int("retentionDays", 1),
  };
  return Object.keys(errors).length > 0 ? { errors } : { payload };
}

export function LimitsFields({ draft, errors, onChange }: { draft: LimitsDraft; errors: LimitsErrors; onChange: (next: LimitsDraft) => void }) {
  const field = (key: keyof LimitsDraft, label: string) => (
    <Input key={key} label={label} name={key} inputMode="decimal" value={draft[key]} placeholder="Unlimited" error={errors[key]} onChange={(e) => onChange({ ...draft, [key]: e.target.value })} />
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {field("maxEmployees", "Employees")}
      {field("monthlyAudioMinutes", "Audio minutes per month")}
      {field("storageLimitGb", "Storage (GB)")}
      {field("monthlyAiAnalyses", "AI analyses per month")}
      {field("monthlyReports", "Reports per month")}
      {field("retentionDays", "Retention (days)")}
    </div>
  );
}

export const describeLimits = (l: Limits): string => {
  const v = (n: number | null) => (n === null ? "∞" : String(n));
  return `Employees ${v(l.maxEmployees)} · Audio min ${v(l.monthlyAudioMinutes)} · AI ${v(l.monthlyAiAnalyses)} · Reports ${v(l.monthlyReports)} · Retention ${l.retentionDays === null ? "∞" : `${l.retentionDays} d`}`;
};
