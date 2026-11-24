"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Headphones } from "lucide-react";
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
    if (organizationCode.trim() === "") {
      errors.organizationCode = "Enter your organization code.";
    }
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
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-ink text-white">
            <Headphones size={26} />
          </div>
          <h1 className="mt-5 text-2xl font-bold text-ink">Welcome back</h1>
          <p className="mt-2 text-sm text-slate-500">Sign in to Call Intelligence</p>
        </div>
        <section className="rounded-2xl border border-line bg-white p-6 shadow-soft sm:p-8">
          <form className="space-y-5" onSubmit={submit} noValidate>
            {notice && (
              <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
                {notice}
              </p>
            )}
            <fieldset className="space-y-5" disabled={submitting}>
              <Input
                name="organizationCode"
                label="Organization code"
                autoComplete="organization"
                placeholder="Enter your organization code"
                maxLength={50}
                required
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
                  <Link href="#forgot-password" className="text-sm font-medium text-brand-700 hover:underline">
                    Forgot password?
                  </Link>
                </div>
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
            <Button type="submit" className="w-full" loading={submitting}>
              {submitting ? "Signing in…" : "Sign in"}
            </Button>
          </form>
          <p className="mt-6 text-center text-xs leading-5 text-slate-400">
            Your session is kept only in this browser tab. Refreshing or closing the tab signs you out.
          </p>
        </section>
        <p className="mt-6 text-center text-xs text-slate-400">© 2026 Durozen Technologies Pvt. Ltd.</p>
      </div>
    </main>
  );
}
