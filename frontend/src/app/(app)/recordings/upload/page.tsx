"use client";

/**
 * Upload recording page (Day 3, C12 -> backend C10 and C11).
 *
 * Employees only (approved permission recordings.upload); other roles see "Not available for your
 * role". Mobile-friendly: drag and drop on desktop, file selection on
 * mobile, real upload progress, and success and failure messages. The checks here only give quick
 * feedback; the server repeats every check and decides the file type from the file itself.
 */
import { type FormEvent, useEffect, useRef, useState } from "react";
import { AudioLines, CheckCircle2, FileAudio, ShieldCheck, UploadCloud, X } from "lucide-react";
import type { LookupItem } from "@/types";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { describeRequestError } from "@/services/api";
import { useSession } from "@/services/auth";
import {
  CALL_OUTCOME_MAX_LENGTH,
  CUSTOMER_REFERENCE_MAX_LENGTH,
  type UploadHandle,
  checkAudioFile,
  describeUploadError,
  listCallCategories,
  listProductServices,
  uploadRecording,
} from "@/services/recordings";

/** The consent sentence, version v1 (owner decision D3-3); the server records that version. */
const CONSENT_TEXT = "I confirm that required recording consent and organizational authorization have been obtained.";

interface FormState {
  recordingDate: string;
  categoryId: string;
  productServiceId: string;
  customerReference: string;
  callOutcome: string;
  consent: boolean;
}

type FieldName = "file" | "recordingDate" | "categoryId" | "productServiceId" | "customerReference" | "callOutcome" | "consent";
type FieldErrors = Partial<Record<FieldName, string>>;

const EMPTY_FORM: FormState = {
  recordingDate: "",
  categoryId: "",
  productServiceId: "",
  customerReference: "",
  callOutcome: "",
  consent: false,
};

const pad = (value: number) => String(value).padStart(2, "0");

/** Today's date on this device, as YYYY-MM-DD. */
function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function UploadPage() {
  const session = useSession();
  if (session === null) {
    return <LoadingState label="Loading" />;
  }
  if (session.user.roleCode !== "EMPLOYEE") {
    return (
      <>
        <PageTitle title="Upload recording" description="Call recordings are uploaded by employees." />
        <Card>
          <EmptyState title="Not available for your role" description="Uploading call recordings is available to employees." />
        </Card>
      </>
    );
  }
  return <EmployeeUpload />;
}

function EmployeeUpload() {
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<UploadHandle | null>(null);
  const [categories, setCategories] = useState<LookupItem[]>([]);
  const [products, setProducts] = useState<LookupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [progress, setProgress] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [categoryList, productList] = await Promise.all([listCallCategories(), listProductServices()]);
        if (!cancelled) {
          setCategories(categoryList);
          setProducts(productList);
        }
      } catch (error: unknown) {
        if (!cancelled) {
          setLoadError(describeRequestError(error));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      // Leaving the page stops an upload that is still running.
      uploadRef.current?.cancel();
    };
  }, []);

  function update<K extends keyof FormState>(name: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: undefined }));
    setResult(null);
  }

  function chooseFile(next: File | undefined) {
    setResult(null);
    setProgress(null);
    if (next === undefined) {
      return;
    }
    const problem = checkAudioFile(next);
    setErrors((current) => ({ ...current, file: problem ?? undefined }));
    setFile(problem === null ? next : null);
  }

  function clearFile() {
    setFile(null);
    setProgress(null);
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  function validate(): FieldErrors {
    const found: FieldErrors = {};
    if (file === null) {
      found.file = errors.file ?? "Choose an audio file to upload.";
    }
    if (form.recordingDate === "") {
      found.recordingDate = "Enter the call date.";
    } else if (form.recordingDate > todayLocal()) {
      found.recordingDate = "The call date cannot be in the future.";
    }
    if (form.categoryId === "") {
      found.categoryId = "Choose a call category.";
    }
    if (form.productServiceId === "") {
      found.productServiceId = "Choose the product or service discussed.";
    }
    if (form.customerReference.trim().length > CUSTOMER_REFERENCE_MAX_LENGTH) {
      found.customerReference = `Use at most ${CUSTOMER_REFERENCE_MAX_LENGTH} characters.`;
    }
    if (form.callOutcome.trim().length > CALL_OUTCOME_MAX_LENGTH) {
      found.callOutcome = `Use at most ${CALL_OUTCOME_MAX_LENGTH} characters.`;
    }
    if (!form.consent) {
      found.consent = "Confirm the consent declaration before uploading.";
    }
    return found;
  }

  /**
   * Moves keyboard focus to the first field that failed validation (in page order), so the error is
   * reached and read immediately. The field errors themselves are announced by their role="alert".
   */
  function focusFirstInvalid(found: FieldErrors) {
    const order: [FieldName, string][] = [
      ["file", "audio-dropzone"],
      ["recordingDate", "recordingDate"],
      ["categoryId", "categoryId"],
      ["productServiceId", "productServiceId"],
      ["customerReference", "customerReference"],
      ["callOutcome", "callOutcome"],
      ["consent", "consent"],
    ];
    const first = order.find(([name]) => Boolean(found[name]));
    if (first !== undefined) {
      // After the errors are rendered.
      window.setTimeout(() => document.getElementById(first[1])?.focus(), 0);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (uploading) {
      return;
    }
    const found = validate();
    setErrors(found);
    setResult(null);
    if (Object.values(found).some(Boolean) || file === null) {
      focusFirstInvalid(found);
      return;
    }
    setUploading(true);
    setProgress(0);
    const handle = uploadRecording(
      {
        file,
        recordingDate: form.recordingDate,
        categoryId: form.categoryId,
        productServiceId: form.productServiceId,
        customerReference: form.customerReference.trim() || null,
        callOutcome: form.callOutcome.trim() || null,
        consentAccepted: form.consent,
      },
      setProgress,
    );
    uploadRef.current = handle;
    try {
      const recording = await handle.done;
      setResult({ kind: "success", message: `Upload complete: ${recording.originalFilename} was uploaded.` });
      clearFile();
      setForm((current) => ({ ...current, customerReference: "", callOutcome: "", consent: false }));
    } catch (error: unknown) {
      setResult({ kind: "error", message: describeUploadError(error) });
      setProgress(null);
    } finally {
      uploadRef.current = null;
      setUploading(false);
    }
  }

  if (loading) {
    return (
      <>
        <PageTitle title="Upload recording" description="Choose a call recording and enter its details." />
        <Card className="p-5">
          <LoadingState label="Loading the upload form" />
        </Card>
      </>
    );
  }

  if (loadError !== "") {
    return (
      <>
        <PageTitle title="Upload recording" description="Choose a call recording and enter its details." />
        <ErrorState message={loadError} />
      </>
    );
  }

  const listsMissing = categories.length === 0 || products.length === 0;

  return (
    <>
      <PageTitle title="Upload recording" description="Choose a call recording and enter its details. Recordings are stored privately." />
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <form className="space-y-5" onSubmit={submit} noValidate>
          <Card className="p-5 sm:p-6">
            <h2 className="font-semibold">Audio file</h2>
            <p className="mt-1 text-sm text-slate-500">MP3, WAV, M4A or AAC, up to 100 MB</p>
            <input
              ref={inputRef}
              type="file"
              accept=".mp3,.wav,.m4a,.aac,audio/*"
              className="sr-only"
              aria-label="Choose audio file"
              disabled={uploading}
              onChange={(event) => chooseFile(event.target.files?.[0])}
            />
            <button
              id="audio-dropzone"
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (!uploading) {
                  chooseFile(event.dataTransfer.files[0]);
                }
              }}
              className={`mt-5 flex min-h-48 w-full flex-col items-center justify-center rounded-xl border-2 border-dashed px-5 text-center transition disabled:cursor-not-allowed disabled:opacity-60 ${dragging ? "border-brand-600 bg-brand-50" : "border-slate-300 bg-slate-50/60 hover:border-brand-400"}`}
            >
              <span className="grid h-12 w-12 place-items-center rounded-full bg-white text-brand-700 shadow-sm">
                <UploadCloud size={22} />
              </span>
              <span className="mt-3 text-sm font-semibold text-slate-800">Drop an audio file here</span>
              <span className="mt-1 text-sm text-slate-500">
                or <span className="font-semibold text-brand-700">browse files</span> on your device
              </span>
            </button>
            {errors.file && (
              <p role="alert" className="mt-3 text-sm text-red-700">
                {errors.file}
              </p>
            )}
            {file && (
              <div className="mt-4 rounded-lg border border-line p-3">
                <div className="flex items-center gap-3">
                  <FileAudio className="shrink-0 text-brand-700" size={20} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{file.name}</p>
                    <p className="text-xs text-slate-500">{formatBytes(file.size)}</p>
                  </div>
                  {!uploading && (
                    <button type="button" onClick={clearFile} aria-label="Remove selected file" className="rounded p-2 text-slate-500 hover:bg-slate-100">
                      <X size={16} />
                    </button>
                  )}
                </div>
                {progress !== null && (
                  <div className="mt-3">
                    <div className="mb-1 flex justify-between text-xs text-slate-500">
                      <span>{progress < 100 ? "Uploading" : "Saving the recording"}</span>
                      <span>{progress}%</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label="Upload progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={progress}
                      className="h-2 overflow-hidden rounded-full bg-slate-100"
                    >
                      <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${progress}%` }} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="font-semibold">Recording details</h2>
            <p className="mt-1 text-sm text-slate-500">Your employee ID is added automatically.</p>
            {listsMissing && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-5 text-amber-900">
                Your organization has no active call categories or products yet. Ask your company administrator to set them up before
                uploading.
              </div>
            )}
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <Input
                label="Customer name or reference (optional)"
                placeholder="e.g. C-418"
                name="customerReference"
                maxLength={CUSTOMER_REFERENCE_MAX_LENGTH}
                value={form.customerReference}
                disabled={uploading}
                error={errors.customerReference}
                onChange={(event) => update("customerReference", event.target.value)}
              />
              <Input
                label="Call date"
                type="date"
                name="recordingDate"
                max={todayLocal()}
                value={form.recordingDate}
                disabled={uploading}
                error={errors.recordingDate}
                onChange={(event) => update("recordingDate", event.target.value)}
              />
              <Select
                label="Call category"
                name="categoryId"
                className="w-full min-w-0 max-w-full"
                value={form.categoryId}
                disabled={uploading || categories.length === 0}
                error={errors.categoryId}
                onChange={(event) => update("categoryId", event.target.value)}
              >
                <option value="">Select a category</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
              <Select
                label="Product or service discussed"
                name="productServiceId"
                className="w-full min-w-0 max-w-full"
                value={form.productServiceId}
                disabled={uploading || products.length === 0}
                error={errors.productServiceId}
                onChange={(event) => update("productServiceId", event.target.value)}
              >
                <option value="">Select a product or service</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </Select>
              <div className="sm:col-span-2">
                <Input
                  label="Call outcome (optional)"
                  placeholder="e.g. Interested, follow-up needed"
                  name="callOutcome"
                  maxLength={CALL_OUTCOME_MAX_LENGTH}
                  value={form.callOutcome}
                  disabled={uploading}
                  error={errors.callOutcome}
                  onChange={(event) => update("callOutcome", event.target.value)}
                />
              </div>
            </div>
            <label className="mt-5 flex items-start gap-3 text-sm leading-5 text-slate-600">
              <input
                id="consent"
                type="checkbox"
                className="mt-1 rounded border-slate-300 text-brand-600 focus:ring-brand-600"
                checked={form.consent}
                disabled={uploading}
                aria-invalid={Boolean(errors.consent)}
                aria-describedby={errors.consent ? "consent-error" : undefined}
                onChange={(event) => update("consent", event.target.checked)}
              />
              <span>{CONSENT_TEXT}</span>
            </label>
            {errors.consent && (
              <p id="consent-error" role="alert" className="mt-2 text-sm text-red-600">
                {errors.consent}
              </p>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              <Button type="submit" loading={uploading} disabled={listsMissing}>
                <UploadCloud size={16} /> Upload recording
              </Button>
              {uploading && (
                <Button type="button" variant="secondary" onClick={() => uploadRef.current?.cancel()}>
                  Cancel upload
                </Button>
              )}
            </div>
            {result?.kind === "success" && (
              <p role="status" className="mt-4 flex items-center gap-2 text-sm text-emerald-700">
                <CheckCircle2 size={17} /> {result.message}
              </p>
            )}
            {result?.kind === "error" && (
              <div className="mt-4">
                <ErrorState message={result.message} />
              </div>
            )}
          </Card>
        </form>

        <Card className="h-fit min-w-0 p-5 sm:p-6">
          <h2 className="text-base font-semibold text-ink">Before you upload</h2>
          <ul className="mt-4 grid gap-3 text-sm leading-5 text-slate-600 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <li className="flex min-w-0 items-start gap-3 rounded-xl border border-line bg-slate-50/60 p-3 sm:p-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-white text-brand-700 shadow-sm">
                <AudioLines size={17} aria-hidden="true" />
              </span>
              <span className="min-w-0 pt-1">Use a clear recording with the complete conversation.</span>
            </li>
            <li className="flex min-w-0 items-start gap-3 rounded-xl border border-line bg-slate-50/60 p-3 sm:p-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-white text-brand-700 shadow-sm">
                <CheckCircle2 size={17} aria-hidden="true" />
              </span>
              <span className="min-w-0 pt-1">Upload only calls with the required consent and company authorization.</span>
            </li>
            <li className="flex min-w-0 items-start gap-3 rounded-xl border border-line bg-slate-50/60 p-3 sm:p-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-white text-brand-700 shadow-sm">
                <FileAudio size={17} aria-hidden="true" />
              </span>
              <span className="min-w-0 pt-1">MP3, WAV, M4A or AAC, up to 100 MB. The server checks every file.</span>
            </li>
            <li className="flex min-w-0 items-start gap-3 rounded-xl border border-line bg-slate-50/60 p-3 sm:p-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-white text-brand-700 shadow-sm">
                <ShieldCheck size={17} aria-hidden="true" />
              </span>
              <span className="min-w-0 pt-1">Recordings are stored privately for your organization.</span>
            </li>
          </ul>
        </Card>
      </div>

    </>
  );
}
