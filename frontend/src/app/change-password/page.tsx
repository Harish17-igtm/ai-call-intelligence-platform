"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { ApiError, describeRequestError } from "@/services/api";
import { changePassword, logout, useSession } from "@/services/auth";

const MIN_LENGTH = 12;
type Errors = Partial<Record<"current" | "next" | "confirm", string>>;

/**
 * First sign-in with a temporary password: the only page that works until the password is changed (the server refuses every other tenant request
 * with PASSWORD_CHANGE_REQUIRED). Nothing typed here is stored or logged; the session token lives only in memory, as everywhere else.
 */
export default function ChangePasswordPage() {
  const router = useRouter();
  const session = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session === null) router.replace("/login");
  }, [session, router]);

  if (session === null) {
    return <main className="flex min-h-screen items-center justify-center p-6"><p role="status" className="text-sm text-slate-500">Redirecting to sign in</p></main>;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Errors = {};
    if (current === "") found.current = "Enter the temporary password you were given.";
    if ([...next].length < MIN_LENGTH) found.next = `Use at least ${String(MIN_LENGTH)} characters.`;
    else if (next === current) found.next = "The new password must be different from the temporary one.";
    if (confirm !== next) found.confirm = "The two new passwords do not match.";
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await changePassword(current, next);
      setCurrent(""); setNext(""); setConfirm("");
      router.replace("/dashboard");
    } catch (error: unknown) {
      setFailure(error instanceof ApiError && error.status === 403 && error.code === "INVALID_CURRENT_PASSWORD" ? "The temporary password is not correct." : describeRequestError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center p-6">
      <form onSubmit={submit} noValidate className="grid w-full gap-4 rounded-xl border border-line bg-white p-6 shadow-soft" aria-labelledby="change-password-title">
        <div>
          <h1 id="change-password-title" className="text-xl font-bold text-ink">Choose your own password</h1>
          <p className="mt-1 text-sm leading-6 text-slate-600">You signed in with a temporary password. Choose a new password with at least {MIN_LENGTH} characters to continue.</p>
        </div>
        <div className="grid gap-1">
          <PasswordInput id="current-password" name="currentPassword" label="Temporary password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          {errors.current !== undefined && <p role="alert" className="text-xs text-red-700">{errors.current}</p>}
        </div>
        <div className="grid gap-1">
          <PasswordInput id="new-password" name="newPassword" label="New password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          {errors.next !== undefined && <p role="alert" className="text-xs text-red-700">{errors.next}</p>}
        </div>
        <div className="grid gap-1">
          <PasswordInput id="confirm-password" name="confirmPassword" label="Confirm new password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          {errors.confirm !== undefined && <p role="alert" className="text-xs text-red-700">{errors.confirm}</p>}
        </div>
        {failure !== null && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{failure}</p>}
        <div className="flex items-center justify-between gap-3">
          <button type="button" className="text-sm font-medium text-slate-600 underline" onClick={() => { logout(); router.replace("/login"); }}>Sign out</button>
          <Button type="submit" loading={busy}>Save new password</Button>
        </div>
      </form>
    </main>
  );
}
