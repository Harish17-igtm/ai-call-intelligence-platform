import { AlertCircle, Inbox, LoaderCircle } from "lucide-react";

export function LoadingState({ label = "Loading" }: { label?: string }) { return <div role="status" className="flex items-center gap-2 py-8 text-sm text-slate-500"><LoaderCircle size={17} className="animate-spin" aria-hidden="true" />{label}</div>; }
export function EmptyState({ title, description }: { title: string; description: string }) { return <div className="flex flex-col items-center px-5 py-12 text-center"><Inbox size={28} className="text-slate-500" aria-hidden="true" /><h3 className="mt-3 font-semibold text-ink">{title}</h3><p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p></div>; }

/**
 * An error message announced to screen readers (role="alert"). Pass `onRetry` to offer a "Try again"
 * button for a failed request; without it the component looks and behaves as before.
 */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      <AlertCircle size={18} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="min-h-10 rounded-lg border border-red-300 bg-white px-4 text-sm font-semibold text-red-800 hover:bg-red-100">
          Try again
        </button>
      )}
    </div>
  );
}
