import type { ApiDepartment } from "@/types";
import { UnexpectedResponseError } from "./api";
import { authorizedRequest } from "./auth";

/**
 * Departments API client (Day 2, C8 -> backend C6).
 *
 * Uses the signed-in session (authorizedRequest): the organization always comes from the
 * server-side session, never from the browser. Every answer is checked; an unexpected shape
 * fails closed with UnexpectedResponseError.
 */

const isText = (value: unknown): value is string => typeof value === "string";
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function parseDepartment(value: unknown): ApiDepartment {
  const department = record(value);
  const { departmentId, name, description, status, createdAt } = department;
  if (
    !isText(departmentId) ||
    !isText(name) ||
    !(description === null || isText(description)) ||
    (status !== "active" && status !== "inactive") ||
    !isText(createdAt)
  ) {
    throw new UnexpectedResponseError();
  }
  return { departmentId, name, description, status, createdAt };
}

/** GET /api/departments - the organization's departments, sorted by name. */
export async function listDepartments(): Promise<ApiDepartment[]> {
  const payload = record(await authorizedRequest<unknown>("/api/departments"));
  if (!Array.isArray(payload.departments)) {
    throw new UnexpectedResponseError();
  }
  return payload.departments.map(parseDepartment);
}

/** POST /api/departments - company administrators only. */
export async function createDepartment(input: { name: string; description: string | null }): Promise<ApiDepartment> {
  const payload = record(await authorizedRequest<unknown>("/api/departments", { method: "POST", body: input }));
  return parseDepartment(payload.department);
}
