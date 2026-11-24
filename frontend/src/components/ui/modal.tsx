"use client";

import { useEffect } from "react";
import { X } from "lucide-react";

export function Modal({ open, title, description, onClose, children }: { open: boolean; title: string; description?: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) { if (event.key === "Escape") onClose(); }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);
  if (!open) return null;
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/40 p-0 sm:items-center sm:p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section role="dialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby={description ? "modal-description" : undefined} className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:max-w-xl sm:rounded-2xl"><header className="flex items-start justify-between border-b border-line px-5 py-4"><div><h2 id="modal-title" className="font-semibold text-ink">{title}</h2>{description && <p id="modal-description" className="mt-1 text-sm text-slate-500">{description}</p>}</div><button onClick={onClose} aria-label="Close dialog" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X size={18} /></button></header><div className="p-5">{children}</div></section></div>;
}

export function ConfirmationDialog({ open, title, message, confirmLabel = "Confirm", onCancel, onConfirm }: { open: boolean; title: string; message: string; confirmLabel?: string; onCancel: () => void; onConfirm: () => void }) {
  return <Modal open={open} title={title} description={message} onClose={onCancel}><div className="flex justify-end gap-2"><button onClick={onCancel} className="min-h-10 rounded-lg border border-line px-4 text-sm font-semibold text-slate-700">Keep editing</button><button onClick={onConfirm} className="min-h-10 rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white">{confirmLabel}</button></div></Modal>;
}
