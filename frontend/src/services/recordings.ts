import type {
  ApiPlayback,
  ApiRecording,
  ApiRecordingDetail,
  ApiRecordingPage,
  ApiRecordingRow,
  LookupItem,
  RecordingEmployeeOption,
  RecordingFilters,
  RecordingUploadInput,
} from "@/types";
import { ApiError, NetworkError, UnexpectedResponseError, describeRequestError, getApiBaseUrl } from "./api";
import { authorizedRequest, getSession, loadCurrentUser } from "./auth";

/**
 * Recordings API client (Day 3, C12 -> backend C10 and C11). Employees only.
 *
 * - The lists (call categories, products/services, own uploads) use the signed-in session
 *   (authorizedRequest): the organization always comes from the server-side session.
 * - The upload uses XMLHttpRequest, because fetch cannot report upload progress. Like apiRequest,
 *   it never sends cookies, adds the Bearer token, and turns every failure into ApiError or
 *   NetworkError. After a 401 the session is re-checked with loadCurrentUser(), which ends an
 *   expired session exactly as every other request does.
 * - The browser's file type is never relied on: the server checks the file itself. The checks
 *   here only give quicker feedback.
 * - Every answer is checked; an unexpected shape fails closed with UnexpectedResponseError.
 * - Never logs requests, files or tokens.
 */

/** Largest file the server accepts: 100 MiB (owner decision D3-1). */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const ALLOWED_EXTENSIONS: readonly string[] = ["mp3", "wav", "m4a", "aac"];
export const CUSTOMER_REFERENCE_MAX_LENGTH = 150;
export const CALL_OUTCOME_MAX_LENGTH = 100;

/** Large files on slow mobile connections need time; the server enforces its own limits. */
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SERVER_TEXT_LENGTH = 300;

/** The user cancelled the upload. */
export class UploadCancelledError extends Error {
  constructor() {
    super("The upload was cancelled.");
    this.name = "UploadCancelledError";
  }
}

const isText = (value: unknown): value is string => typeof value === "string";
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const shortText = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_SERVER_TEXT_LENGTH ? value : undefined;

function parseLookupItem(value: unknown): LookupItem {
  const { id, name } = record(value);
  if (!isText(id) || !isText(name)) {
    throw new UnexpectedResponseError();
  }
  return { id, name };
}

const UPLOAD_STATUSES = new Set(["uploading", "uploaded", "failed"]);

function parseRecording(value: unknown): ApiRecording {
  const item = record(value);
  const {
    recordingId,
    originalFilename,
    recordingDate,
    categoryName,
    productServiceName,
    uploadStatus,
    recordingStatus,
    fileSizeBytes,
    uploadedAt,
    createdAt,
  } = item;
  if (
    !isText(recordingId) ||
    !isText(originalFilename) ||
    !isText(recordingDate) ||
    !isText(categoryName) ||
    !isText(productServiceName) ||
    !isText(uploadStatus) ||
    !UPLOAD_STATUSES.has(uploadStatus) ||
    !(recordingStatus === null || isText(recordingStatus)) ||
    !(fileSizeBytes === null || (typeof fileSizeBytes === "number" && Number.isSafeInteger(fileSizeBytes))) ||
    !(uploadedAt === null || isText(uploadedAt)) ||
    !isText(createdAt)
  ) {
    throw new UnexpectedResponseError();
  }
  return {
    recordingId,
    originalFilename,
    recordingDate,
    categoryName,
    productServiceName,
    uploadStatus: uploadStatus as ApiRecording["uploadStatus"],
    recordingStatus,
    fileSizeBytes,
    uploadedAt,
    createdAt,
  };
}

async function listOf<T>(path: string, property: string, parse: (value: unknown) => T): Promise<T[]> {
  const payload = record(await authorizedRequest<unknown>(path));
  const items = payload[property];
  if (!Array.isArray(items)) {
    throw new UnexpectedResponseError();
  }
  return items.map(parse);
}

/** GET /api/call-categories - the organization's active call categories, sorted by name. */
export function listCallCategories(): Promise<LookupItem[]> {
  return listOf("/api/call-categories", "categories", parseLookupItem);
}

/** GET /api/product-services - the organization's active products/services, sorted by name. */
export function listProductServices(): Promise<LookupItem[]> {
  return listOf("/api/product-services", "productServices", parseLookupItem);
}

/** GET /api/recordings/mine - the signed-in employee's own uploads, newest first (at most 20). */
export function listMyRecordings(): Promise<ApiRecording[]> {
  return listOf("/api/recordings/mine", "recordings", parseRecording);
}

/** The extension of a file name in lower case, or "" when it has none. */
export function extensionOfName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** A quick check before sending; the server repeats every check. Returns a message or null. */
export function checkAudioFile(file: File): string | null {
  if (!ALLOWED_EXTENSIONS.includes(extensionOfName(file.name))) {
    return "Choose an MP3, WAV, M4A or AAC audio file.";
  }
  if (file.size === 0) {
    return "The audio file is empty.";
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return "The audio file is larger than 100 MB.";
  }
  return null;
}

function toApiError(status: number, payload: unknown): ApiError {
  const fields = record(record(payload).error);
  return new ApiError(
    status,
    shortText(fields.code) ?? `HTTP_${status}`,
    shortText(fields.message) ?? "The request failed.",
    shortText(fields.requestId),
  );
}

export interface UploadHandle {
  /** Settles with the stored recording, or with ApiError, NetworkError or UploadCancelledError. */
  readonly done: Promise<ApiRecording>;
  /** Stops the upload; `done` then fails with UploadCancelledError. */
  cancel(): void;
}

/** POST /api/recordings (multipart/form-data) with real upload progress (0-100). */
export function uploadRecording(input: RecordingUploadInput, onProgress: (percent: number) => void): UploadHandle {
  let active: XMLHttpRequest | null = null;
  const done = new Promise<ApiRecording>((resolve, reject) => {
    const session = getSession();
    if (session === null) {
      reject(new ApiError(401, "UNAUTHORIZED", "Authentication is required.", undefined));
      return;
    }
    let url: string;
    try {
      url = `${getApiBaseUrl()}/api/recordings`;
    } catch (error: unknown) {
      reject(error);
      return;
    }

    // Text fields first, then the file.
    const form = new FormData();
    form.append("recordingDate", input.recordingDate);
    form.append("categoryId", input.categoryId);
    form.append("productServiceId", input.productServiceId);
    if (input.customerReference !== null) {
      form.append("customerReference", input.customerReference);
    }
    if (input.callOutcome !== null) {
      form.append("callOutcome", input.callOutcome);
    }
    form.append("consentAccepted", input.consentAccepted ? "true" : "false");
    form.append("audioFile", input.file, input.file.name);

    const xhr = new XMLHttpRequest();
    active = xhr;
    xhr.open("POST", url);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("Authorization", `Bearer ${session.accessToken}`);
    xhr.withCredentials = false;
    xhr.timeout = UPLOAD_TIMEOUT_MS;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => {
      let payload: unknown;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        payload = undefined;
      }
      if (xhr.status === 201) {
        try {
          resolve(parseRecording(record(payload).recording));
        } catch (error: unknown) {
          reject(error);
        }
        return;
      }
      if (xhr.status === 401) {
        // Ends the session as "expired" if the server no longer accepts it (same as other requests).
        loadCurrentUser().catch(() => undefined);
      }
      reject(toApiError(xhr.status, payload));
    };
    xhr.onerror = () => reject(new NetworkError());
    xhr.ontimeout = () => reject(new NetworkError());
    xhr.onabort = () => reject(new UploadCancelledError());
    xhr.send(form);
  });
  return {
    done,
    cancel: () => {
      active?.abort();
    },
  };
}

/**
 * One safe, user-facing message for a failed upload. The upload API answers 400, 403, 409, 413,
 * 415 and 422 with fixed messages written for users; everything else uses the common texts.
 */
export function describeUploadError(error: unknown): string {
  if (error instanceof UploadCancelledError) {
    return error.message;
  }
  if (error instanceof ApiError && [400, 403, 409, 413, 415, 422].includes(error.status)) {
    return error.message;
  }
  return describeRequestError(error);
}

// ---------------------------------------------------------------------------
// Day 4: history, detail and playback (backend C13 and C14). Every role may call these; the server
// decides what each role sees. Nothing here is a security boundary.
// ---------------------------------------------------------------------------

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const textOrNull = (value: unknown): string | null | undefined => (value === null ? null : typeof value === "string" ? value : undefined);

function parseRecordingRow(value: unknown): ApiRecordingRow {
  const item = record(value);
  const employee = record(item.employee);
  const { recordingId, originalFilename, recordingDate, categoryName, productServiceName, uploadStatus, createdAt } = item;
  const customerReference = textOrNull(item.customerReference);
  const callOutcome = textOrNull(item.callOutcome);
  const recordingStatus = textOrNull(item.recordingStatus);
  const uploadedAt = textOrNull(item.uploadedAt);
  const fileSizeBytes = item.fileSizeBytes === null ? null : isCount(item.fileSizeBytes) ? item.fileSizeBytes : undefined;
  if (
    !isText(recordingId) ||
    !isText(employee.employeeId) ||
    !isText(employee.employeeCode) ||
    !isText(employee.fullName) ||
    !isText(originalFilename) ||
    !isText(recordingDate) ||
    !isText(categoryName) ||
    !isText(productServiceName) ||
    !isText(uploadStatus) ||
    !UPLOAD_STATUSES.has(uploadStatus) ||
    item.analysisStatus !== "pending" ||
    customerReference === undefined ||
    callOutcome === undefined ||
    recordingStatus === undefined ||
    uploadedAt === undefined ||
    fileSizeBytes === undefined ||
    !isText(createdAt)
  ) {
    throw new UnexpectedResponseError();
  }
  return {
    recordingId,
    employee: { employeeId: employee.employeeId, employeeCode: employee.employeeCode, fullName: employee.fullName },
    originalFilename,
    recordingDate,
    categoryName,
    productServiceName,
    customerReference,
    callOutcome,
    uploadStatus: uploadStatus as ApiRecordingRow["uploadStatus"],
    recordingStatus,
    analysisStatus: "pending",
    fileSizeBytes,
    uploadedAt,
    createdAt,
  };
}

function parseRecordingDetail(value: unknown): ApiRecordingDetail {
  const item = record(value);
  const description = textOrNull(item.description);
  const { consentVersion, consentDeclaredAt, contentType, canPlay } = item;
  const durationSeconds = item.durationSeconds === null ? null : typeof item.durationSeconds === "number" ? item.durationSeconds : undefined;
  if (
    description === undefined ||
    !isText(consentVersion) ||
    !isText(consentDeclaredAt) ||
    !isText(contentType) ||
    typeof canPlay !== "boolean" ||
    durationSeconds === undefined
  ) {
    throw new UnexpectedResponseError();
  }
  return { ...parseRecordingRow(value), description, consentVersion, consentDeclaredAt, contentType, durationSeconds, canPlay };
}

/** GET /api/recordings: the recordings the signed-in user may see (own, team or organization). */
export async function listRecordingHistory(filters: RecordingFilters): Promise<ApiRecordingPage> {
  const parameters = new URLSearchParams({ page: String(filters.page), pageSize: String(filters.pageSize) });
  if (filters.from !== "") parameters.set("from", filters.from);
  if (filters.to !== "") parameters.set("to", filters.to);
  if (filters.uploadStatus !== "") parameters.set("uploadStatus", filters.uploadStatus);
  const search = filters.search.trim();
  if (search !== "") parameters.set("search", search);
  if (filters.employeeId !== "") parameters.set("employeeId", filters.employeeId);
  if (filters.sortBy !== "") {
    // The server accepts the two sort parameters only together.
    parameters.set("sortBy", filters.sortBy);
    parameters.set("sortDirection", filters.sortDirection);
  }
  const payload = record(await authorizedRequest<unknown>(`/api/recordings?${parameters.toString()}`));
  if (!Array.isArray(payload.recordings) || !isCount(payload.page) || !isCount(payload.pageSize) || !isCount(payload.total)) {
    throw new UnexpectedResponseError();
  }
  return { recordings: payload.recordings.map(parseRecordingRow), page: payload.page, pageSize: payload.pageSize, total: payload.total };
}

/**
 * GET /api/recordings/employee-options: up to 50 employees (name or code containing the search
 * text, at least 2 characters) whose recordings the signed-in user may see. The server decides who
 * is offered; an employee is only ever offered themselves.
 */
export async function listRecordingEmployeeOptions(search: string): Promise<RecordingEmployeeOption[]> {
  const payload = record(
    await authorizedRequest<unknown>(`/api/recordings/employee-options?${new URLSearchParams({ search: search.trim() }).toString()}`),
  );
  if (!Array.isArray(payload.employees)) {
    throw new UnexpectedResponseError();
  }
  return payload.employees.map((value: unknown) => {
    const item = record(value);
    if (!isText(item.employeeId) || !isText(item.employeeCode) || !isText(item.fullName)) {
      throw new UnexpectedResponseError();
    }
    return { employeeId: item.employeeId, employeeCode: item.employeeCode, fullName: item.fullName };
  });
}

/** GET /api/recordings/:recordingId; a recording the user may not see answers 404, like a missing one. */
export async function getRecordingDetail(recordingId: string): Promise<ApiRecordingDetail> {
  const payload = record(await authorizedRequest<unknown>(`/api/recordings/${encodeURIComponent(recordingId)}`));
  return parseRecordingDetail(payload.recording);
}

/**
 * POST /api/recordings/:recordingId/playback-url: a short-lived link (about 5 minutes). Keep it only
 * in the page's memory and hand it straight to the audio player; never store or log it.
 */
export async function requestPlaybackUrl(recordingId: string): Promise<ApiPlayback> {
  const payload = record(
    await authorizedRequest<unknown>(`/api/recordings/${encodeURIComponent(recordingId)}/playback-url`, { method: "POST" }),
  );
  const { url, expiresAt, expiresInSeconds, contentType } = record(payload.playback);
  if (!isText(url) || !isText(expiresAt) || !isCount(expiresInSeconds) || !isText(contentType)) {
    throw new UnexpectedResponseError();
  }
  let protocol = "";
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new UnexpectedResponseError();
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new UnexpectedResponseError();
  }
  return { url, expiresAt, expiresInSeconds, contentType };
}

/** Readable size, for example "31 KB" or "1.2 MB". */
export function formatFileSize(bytes: number | null): string {
  if (bytes === null) return "-";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A call date such as "24 Nov 2026" from "2026-11-24". */
export function formatCallDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}
