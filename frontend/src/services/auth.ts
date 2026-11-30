import { useSyncExternalStore } from "react";
import { ApiError, UnexpectedResponseError, apiRequest } from "./api";

/**
 * Browser session for tenant users (Y4 Stage 4).
 *
 * Owner-approved design J-6: the access token lives ONLY in this module's memory. It is never
 * written to localStorage, sessionStorage, cookies or the URL, so a page refresh or a new tab
 * starts signed out. There are no refresh tokens yet (DD-08c), so a session ends when its
 * access token expires (15 minutes) and the user signs in again.
 *
 * - signIn() calls POST /api/auth/login and keeps the returned token in memory.
 * - loadCurrentUser() calls GET /api/auth/me; the role and names from the server (database)
 *   replace the values from the login response.
 * - authorizedRequest() sends the token and ends the session when the server answers 401.
 * - The session ends automatically when the token expires; pages using useSession() then
 *   re-render and the protected layout sends the user to /login.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SessionUser {
  readonly userId: string;
  readonly organizationId: string | null;
  readonly roleCode: string;
  /** Loaded from GET /api/auth/me; null until then. */
  readonly fullName: string | null;
  readonly organizationName: string | null;
}

export interface Session {
  readonly accessToken: string;
  /** Token expiry in seconds since the epoch, as reported by the server. */
  readonly expiresAt: number;
  readonly user: SessionUser;
}

export interface LoginCredentials {
  readonly organizationCode: string;
  readonly loginIdentifier: string;
  readonly password: string;
}

export type SessionEndReason = "signed_out" | "expired";

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------

/** The approved maximum token lifetime; also used when the browser clock looks wrong. */
const MAX_SESSION_MS = 15 * 60 * 1000;
const CLOCK_SKEW_ALLOWANCE_MS = 60 * 1000;

let session: Session | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let lastEndReason: SessionEndReason | null = null;
let profileRequest: Promise<SessionUser | null> | null = null;
const listeners = new Set<() => void>();

function setSession(next: Session | null): void {
  session = next;
  for (const listener of listeners) {
    listener();
  }
}

function clearExpiryTimer(): void {
  if (expiryTimer !== undefined) {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
  }
}

function scheduleExpiry(expiresAt: number): void {
  clearExpiryTimer();
  const remaining = expiresAt * 1000 - Date.now();
  // A remaining time outside (0, 15 min + allowance] means the browser clock is off: fall back
  // to the approved maximum. The server still rejects an expired token with 401, which also
  // ends the session (see authorizedRequest).
  const delay = remaining > 0 && remaining <= MAX_SESSION_MS + CLOCK_SKEW_ALLOWANCE_MS ? remaining : MAX_SESSION_MS;
  expiryTimer = setTimeout(() => endSession("expired"), delay);
}

function endSession(reason: SessionEndReason): void {
  clearExpiryTimer();
  profileRequest = null;
  if (session === null) {
    return;
  }
  lastEndReason = reason;
  setSession(null);
}

/** The current session, or null when signed out. */
export function getSession(): Session | null {
  return session;
}

/** Signs out in this tab (the token is discarded; it is not revoked on the server). */
export function logout(): void {
  endSession("signed_out");
}

/** Why the last session ended, returned once (for a one-time message on the login page). */
export function consumeSessionEndReason(): SessionEndReason | null {
  const reason = lastEndReason;
  lastEndReason = null;
  return reason;
}

// ---------------------------------------------------------------------------
// React binding
// ---------------------------------------------------------------------------

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The current session; re-renders the component whenever it changes. Null on the server. */
export function useSession(): Session | null {
  return useSyncExternalStore(subscribe, getSession, () => null);
}

// ---------------------------------------------------------------------------
// Response validation (the server's answers are checked, never trusted blindly)
// ---------------------------------------------------------------------------

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function parseLoginResponse(payload: unknown): Session {
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const user = (typeof body.user === "object" && body.user !== null ? body.user : {}) as Record<string, unknown>;
  if (
    !isText(body.accessToken) ||
    body.tokenType !== "Bearer" ||
    typeof body.expiresAt !== "number" ||
    !Number.isFinite(body.expiresAt) ||
    !isText(user.userId) ||
    !(isText(user.organizationId) || user.organizationId === null) ||
    !isText(user.roleCode)
  ) {
    throw new UnexpectedResponseError();
  }
  return {
    accessToken: body.accessToken,
    expiresAt: body.expiresAt,
    user: {
      userId: user.userId,
      organizationId: user.organizationId,
      roleCode: user.roleCode,
      fullName: null,
      organizationName: null,
    },
  };
}

function parseMeResponse(payload: unknown): SessionUser {
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const user = (typeof body.user === "object" && body.user !== null ? body.user : {}) as Record<string, unknown>;
  if (
    !isText(user.userId) ||
    !isText(user.organizationId) ||
    !isText(user.roleCode) ||
    !isText(user.fullName) ||
    !isText(user.organizationName)
  ) {
    throw new UnexpectedResponseError();
  }

  return {
    userId: user.userId,
    organizationId: user.organizationId,
    roleCode: user.roleCode,
    fullName: user.fullName,
    organizationName: user.organizationName,
  };
}

function parsePlatformMeResponse(payload: unknown): SessionUser {
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const user = (typeof body.user === "object" && body.user !== null ? body.user : {}) as Record<string, unknown>;
  if (
    !isText(user.userId) ||
    user.organizationId !== null ||
    user.roleCode !== "SUPER_ADMIN" ||
    !isText(user.fullName) ||
    typeof user.email !== "string"
  ) {
    throw new UnexpectedResponseError();
  }
  return {
    userId: user.userId,
    organizationId: null,
    roleCode: "SUPER_ADMIN",
    fullName: user.fullName,
    organizationName: null,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Signs in with the organization code, login ID and password. Errors come from services/api. */
export async function signIn(credentials: LoginCredentials): Promise<Session> {
  const organizationCode = credentials.organizationCode.trim();
  const payload = await apiRequest<unknown>("/api/auth/login", {
    method: "POST",
    body: {
      organizationCode: organizationCode === "" ? null : organizationCode,
      loginIdentifier: credentials.loginIdentifier,
      password: credentials.password,
    },
  });
  const next = parseLoginResponse(payload);
  profileRequest = null;
  lastEndReason = null;
  setSession(next);
  scheduleExpiry(next.expiresAt);
  return next;
}

/**
 * Changes the signed-in user's own password (the first sign-in with a temporary password is refused everywhere else until this succeeds).
 * On success the server issues a fresh token, which replaces the session token in memory. Neither password is stored or logged here.
 * Errors come from services/api (403 = wrong current password, 422 = weak or reused new password); they do NOT end the session.
 */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const current = session;
  const payload = await authorizedRequest<unknown>("/api/auth/change-password", { method: "POST", body: { currentPassword, newPassword } });
  const next = parseLoginResponse(payload);
  if (current === null || session !== current) {
    return;   // signed out while the request was running: nothing to replace
  }
  profileRequest = null;
  setSession(next);
  scheduleExpiry(next.expiresAt);
}

/** Sends an authenticated request; a 401 answer ends the session (the token is no longer valid). */
export async function authorizedRequest<T>(path: string, options: { method?: "GET" | "POST" | "PATCH" | "PUT"; body?: unknown } = {}): Promise<T> {
  const current = session;
  if (current === null) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication is required.", undefined);
  }
  try {
    return await apiRequest<T>(path, { ...options, token: current.accessToken });
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 401 && session === current) {
      endSession("expired");
    }
    throw error;
  }
}

/**
 * Loads the signed-in user's name, organization name and CURRENT role from the server.
 * Concurrent calls share one request. Returns null when signed out.
 */
export function loadCurrentUser(): Promise<SessionUser | null> {
  if (profileRequest !== null) {
    return profileRequest;
  }
  const current = session;
  if (current === null) {
    return Promise.resolve(null);
  }
  const request = (async () => {
    const user = current.user.roleCode === "SUPER_ADMIN"
      ? parsePlatformMeResponse(await authorizedRequest<unknown>("/api/platform/auth/me"))
      : parseMeResponse(await authorizedRequest<unknown>("/api/auth/me"));
    if (session !== current) {
      return null;
    }
    if (user.userId !== current.user.userId || user.organizationId !== current.user.organizationId) {
      // The server describes a different account than the one that signed in: start over.
      endSession("expired");
      throw new UnexpectedResponseError();
    }
    setSession({ ...current, user });
    return user;
  })();
  profileRequest = request;
  request.catch(() => undefined).finally(() => {
    if (profileRequest === request) {
      profileRequest = null;
    }
  });
  return request;
}

const ROLE_LABELS: Readonly<Record<string, string>> = {
  COMPANY_ADMIN: "Company Admin",
  MANAGER: "Manager",
  EMPLOYEE: "Employee",
  SUPER_ADMIN: "Super Admin",
};

/** A readable name for a role code. */
export function roleLabel(roleCode: string): string {
  return ROLE_LABELS[roleCode] ?? roleCode;
}
