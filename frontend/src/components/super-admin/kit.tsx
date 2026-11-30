"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { errorMessage } from "@/services/platform";

export interface Remote<T> { readonly data: T | null; readonly error: string | null; readonly loading: boolean; readonly reload: () => void }

/**
 * Loads data for a page. `key` must change whenever the inputs change (for example JSON.stringify of the filters); a response
 * that arrives after a newer request was started is ignored, so a slow answer can never overwrite a newer one.
 */
export function useRemote<T>(key: string, load: () => Promise<T>): Remote<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  const latest = useRef(0);

  useEffect(() => {
    const id = latest.current + 1;
    latest.current = id;
    setState((previous) => ({ ...previous, error: null, loading: true }));
    loader.current().then(
      (data) => { if (latest.current === id) setState({ data, error: null, loading: false }); },
      (error: unknown) => { if (latest.current === id) setState({ data: null, error: errorMessage(error), loading: false }); },
    );
  }, [key, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { ...state, reload };
}

const TONES: Readonly<Record<string, "green" | "amber" | "red" | "blue" | "neutral">> = {
  active: "green", trial: "blue", inactive: "neutral", suspended: "red", expired: "amber", cancelled: "amber", retired: "amber",
};
export function StatusBadge({ status }: { status: string | null }) {
  if (status === null) return <span className="text-slate-400">—</span>;
  return <Badge tone={TONES[status] ?? "neutral"}>{status}</Badge>;
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-slate-600">
      <span>{total === 0 ? "No results" : `Page ${page} of ${pages} · ${total} result${total === 1 ? "" : "s"}`}</span>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button type="button" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </nav>
  );
}

/**
 * Confirmation for a sensitive action. A reason is REQUIRED (it is written to the audit log); the action runs only after the
 * administrator confirms, failures are shown inside the dialog, and the dialog closes only on success.
 */
export function ReasonDialog({ open, title, description, confirmLabel, danger = false, onConfirm, onClose }: {
  open: boolean; title: string; description: string; confirmLabel: string; danger?: boolean;
  onConfirm: (reason: string) => Promise<void>; onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (open) { setReason(""); setError(null); setBusy(false); } }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = reason.trim();
    if (trimmed === "") { setError("Please enter a reason. It is recorded in the audit log."); return; }
    setBusy(true); setError(null);
    try { await onConfirm(trimmed); onClose(); } catch (e: unknown) { setError(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} title={title} description={description} onClose={busy ? () => undefined : onClose}>
      <form onSubmit={submit} className="grid gap-4" noValidate>
        <Input label="Reason (required)" name="reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
        {error !== null && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} loading={busy}>{confirmLabel}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return <div role="note" className="rounded-xl border border-line bg-[var(--ui-surface-muted)] p-4 text-sm leading-6 text-slate-600">{children}</div>;
}

export function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-white p-5 shadow-soft">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold text-ink">{value}</p>
      {hint !== undefined && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
