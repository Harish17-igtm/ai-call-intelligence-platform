import type { ApiEmployee, EmployeeChangesInput, NewEmployeeInput } from "@/types";
import { UnexpectedResponseError } from "./api";
import { authorizedRequest } from "./auth";

/**
 * Employees API client (Day 2, C8 -> backend C7).
 *
 * Uses the signed-in session (authorizedRequest): the organization always comes from the
 * server-side session, never from the browser. Every answer is checked; an unexpected shape
 * fails closed with UnexpectedResponseError. Passwords are only ever sent (POST), never received.
 */

const isText = (value: unknown): value is string => typeof value === "string";
const isOptionalText = (value: unknown): value is string | null => value === null || typeof value === "string";
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function parseDepartmentRef(value: unknown): ApiEmployee["department"] {
  if (value === null) {
    return null;
  }
  const { departmentId, name } = record(value);
  if (!isText(departmentId) || !isText(name)) {
    throw new UnexpectedResponseError();
  }
  return { departmentId, name };
}

function parseManagerRef(value: unknown): ApiEmployee["manager"] {
  if (value === null) {
    return null;
  }
  const { employeeId, fullName } = record(value);
  if (!isText(employeeId) || !isText(fullName)) {
    throw new UnexpectedResponseError();
  }
  return { employeeId, fullName };
}

function parseEmployee(value: unknown): ApiEmployee {
  const employee = record(value);
  const {
    employeeId,
    employeeCode,
    fullName,
    email,
    roleCode,
    accountStatus,
    employmentStatus,
    designation,
    joiningDate,
    manageable,
  } = employee;
  if (
    !isText(employeeId) ||
    !isText(employeeCode) ||
    !isText(fullName) ||
    !isOptionalText(email) ||
    !isOptionalText(roleCode) ||
    !(accountStatus === null || accountStatus === "active" || accountStatus === "inactive" || accountStatus === "suspended") ||
    (employmentStatus !== "active" && employmentStatus !== "inactive") ||
    !isOptionalText(designation) ||
    !isOptionalText(joiningDate) ||
    typeof manageable !== "boolean" ||
    !("department" in employee) ||
    !("manager" in employee)
  ) {
    throw new UnexpectedResponseError();
  }
  return {
    employeeId,
    employeeCode,
    fullName,
    email,
    roleCode,
    accountStatus,
    employmentStatus,
    designation,
    joiningDate,
    department: parseDepartmentRef(employee.department),
    manager: parseManagerRef(employee.manager),
    manageable,
  };
}

const employeePath = (employeeId: string): string => `/api/employees/${encodeURIComponent(employeeId)}`;

/** GET /api/employees - the organization's employees, sorted by name. */
export async function listEmployees(): Promise<ApiEmployee[]> {
  const payload = record(await authorizedRequest<unknown>("/api/employees"));
  if (!Array.isArray(payload.employees)) {
    throw new UnexpectedResponseError();
  }
  return payload.employees.map(parseEmployee);
}

/** POST /api/employees - creates the employee and their login (role EMPLOYEE or MANAGER). */
export async function createEmployee(input: NewEmployeeInput): Promise<ApiEmployee> {
  const payload = record(await authorizedRequest<unknown>("/api/employees", { method: "POST", body: input }));
  return parseEmployee(payload.employee);
}

/** PATCH /api/employees/:employeeId - only the changed fields; null clears a value. */
export async function updateEmployee(employeeId: string, changes: EmployeeChangesInput): Promise<ApiEmployee> {
  const payload = record(await authorizedRequest<unknown>(employeePath(employeeId), { method: "PATCH", body: changes }));
  return parseEmployee(payload.employee);
}

/** PATCH /api/employees/:employeeId/deactivate - the employee and their login become inactive. */
export async function deactivateEmployee(employeeId: string): Promise<ApiEmployee> {
  const payload = record(await authorizedRequest<unknown>(`${employeePath(employeeId)}/deactivate`, { method: "PATCH" }));
  return parseEmployee(payload.employee);
}
