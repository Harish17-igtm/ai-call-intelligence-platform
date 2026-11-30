"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Headphones, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { ApiConfigurationError, ApiError, NetworkError } from "@/services/api";
import { consumeSessionEndReason, getSession, signIn } from "@/services/auth";

type FieldName = "organizationCode" | "loginIdentifier" | "password";
type FieldErrors = Partial<Record<FieldName, string>>;

/** One safe message per kind of failure. Never repeats what the user typed. */
function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 400:
        return "Please check the details you entered and try again.";
      case 401:
        return "Invalid organization code, login ID or password.";
      case 429:
        return "Too many sign-in attempts. Please wait a minute and try again.";
      case 503:
        return "The service is temporarily unavailable. Please try again later.";
      default:
        return "Sign-in failed. Please try again.";
    }
  }
  if (error instanceof NetworkError) {
    return "Cannot reach the server. Please check your connection and try again.";
  }
  if (error instanceof ApiConfigurationError) {
    return "The app is not configured to reach the server (NEXT_PUBLIC_API_BASE_URL is not set).";
  }
  return "Something went wrong. Please try again.";
}

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showPasswordResetNotice, setShowPasswordResetNotice] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (getSession() !== null) {
      router.replace("/dashboard");
      return;
    }
    const reason = consumeSessionEndReason();
    if (reason === "expired") {
      setNotice("Your session has ended. Please sign in again.");
    } else if (reason === "signed_out") {
      setNotice("You have been signed out.");
    }
  }, [router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    const organizationCode = String(data.get("organizationCode") ?? "");
    const loginIdentifier = String(data.get("loginIdentifier") ?? "");
    const password = String(data.get("password") ?? "");

    const errors: FieldErrors = {};
    if (loginIdentifier.trim() === "") {
      errors.loginIdentifier = "Enter your employee ID or email.";
    }
    if (password === "") {
      errors.password = "Enter your password.";
    }
    setFieldErrors(errors);
    setError("");
    setNotice("");
    if (Object.keys(errors).length > 0) {
      return;
    }

    setSubmitting(true);
    try {
      // Values are sent exactly as typed; the server trims the code and the identifier itself.
      await signIn({ organizationCode, loginIdentifier, password });
      router.replace("/dashboard");
    } catch (failure: unknown) {
      setError(messageFor(failure));
      const passwordField = form.elements.namedItem("password");
      if (passwordField instanceof HTMLInputElement) {
        passwordField.value = "";
      }
      setSubmitting(false);
    }
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 px-4 py-8 sm:px-6">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -left-24 -top-20 h-72 w-72 rounded-full bg-blue-500/20 blur-3xl" />
        <div className="absolute -bottom-28 -right-20 h-96 w-96 rounded-full bg-indigo-400/15 blur-3xl" />
      </div>
      <div className="relative grid w-full max-w-5xl overflow-hidden rounded-3xl border border-white/15 bg-white shadow-2xl shadow-slate-950/30 lg:min-h-[640px] lg:grid-cols-[0.95fr_1.05fr]">
        <aside className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-slate-900 via-slate-900 to-blue-950 p-10 text-white lg:flex xl:p-12">
          <div aria-hidden="true" className="absolute -right-24 top-1/4 h-72 w-72 rounded-full border border-white/10" />
          <div className="relative flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white/10 ring-1 ring-white/15">
              <Headphones size={23} />
            </div>
            <span className="text-sm font-semibold tracking-wide">AI Call Intelligence</span>
          </div>
          <div className="relative max-w-sm">
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-blue-200">Your workspace</p>
            <h2 className="mt-4 text-4xl font-bold leading-tight tracking-tight">Welcome back.</h2>
            <p className="mt-4 text-base leading-7 text-slate-300">
              Sign in with your organization credentials to continue to your workspace.
            </p>
          </div>
          <p className="relative border-t border-white/10 pt-5 text-xs leading-5 text-slate-400">
            Call management for your organization.
          </p>
        </aside>

        <section className="flex items-center px-6 py-8 sm:px-10 sm:py-12 lg:px-12" aria-labelledby="login-heading">
          <div className="mx-auto w-full max-w-md">
            <div className="mb-8 flex items-center gap-3 lg:hidden">
              <div className="grid h-11 w-11 place-items-center rounded-xl bg-ink text-white shadow-sm">
                <Headphones size={21} />
              </div>
              <span className="text-sm font-semibold text-ink">AI Call Intelligence</span>
            </div>
            <div className="mb-7">
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand-700">Sign in</p>
              <h1 id="login-heading" className="mt-2 text-3xl font-bold tracking-tight text-slate-900">
                Welcome back
              </h1>
              <p className="mt-2 text-sm leading-6 text-slate-500">Enter your details to access your workspace.</p>
            </div>
            <form action="/login" method="post" className="space-y-5" onSubmit={submit} noValidate>
              {notice && (
                <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
                  {notice}
                </p>
              )}
              <fieldset className="space-y-5" disabled={submitting}>
                <Input
                  name="organizationCode"
                  label="Organization code (leave blank for Super Admin)"
                  autoComplete="organization"
                  placeholder="Enter your organization code"
                  maxLength={50}
                  error={fieldErrors.organizationCode}
                />
                <Input
                  name="loginIdentifier"
                  label="Employee ID or email"
                  autoComplete="username"
                  placeholder="e.g. EMP-1042 or name@company.com"
                  maxLength={255}
                  required
                  error={fieldErrors.loginIdentifier}
                />
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span />
                    <button
                      type="button"
                      aria-expanded={showPasswordResetNotice}
                      aria-controls="password-reset-notice"
                      onClick={() => setShowPasswordResetNotice(true)}
                      className="min-h-10 rounded px-1 text-sm font-medium text-brand-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                    >
                      Forgot password?
                    </button>
                  </div>
                  {showPasswordResetNotice && (
                    <div
                      id="password-reset-notice"
                      role="status"
                      className="mb-3 flex items-start justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900"
                    >
                      <p>Password resets are not available here. Please contact your organization administrator for help signing in.</p>
                      <button
                        type="button"
                        aria-label="Dismiss password reset information"
                        onClick={() => setShowPasswordResetNotice(false)}
                        className="-mr-1 -mt-1 shrink-0 rounded p-1 text-blue-800 hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                  <PasswordInput
                    name="password"
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    maxLength={1024}
                    required
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={fieldErrors.password ? "password-error" : undefined}
                  />
                  {fieldErrors.password && (
                    <p id="password-error" className="mt-1.5 text-sm text-red-600">
                      {fieldErrors.password}
                    </p>
                  )}
                </div>
              </fieldset>
              {error && (
                <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  {error}
                </p>
              )}
              <Button
                type="submit"
                className="w-full shadow-lg shadow-brand-600/20 focus-visible:ring-2 focus-visible:ring-brand-700 focus-visible:ring-offset-2"
                loading={submitting}
              >
                {submitting ? "Signing in…" : "Sign in"}
              </Button>
            </form>
            <p className="mt-6 text-center text-xs leading-5 text-slate-500">
              Your session is kept only in this browser tab. Refreshing or closing the tab signs you out.
            </p>
            <p className="mt-5 text-center text-xs text-slate-500">© 2026 AI Call Intelligence</p>
          </div>
        </section>
      </div>
    </main>
  );
}
