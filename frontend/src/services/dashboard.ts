import type { ApiDashboardStats } from "@/types";
import { UnexpectedResponseError } from "./api";
import { authorizedRequest } from "./auth";

/**
 * Dashboard statistics client (Day 4, C15 -> backend GET /api/dashboard/stats).
 *
 * Uses the signed-in session (authorizedRequest). The server scopes the numbers to the user's role:
 * an employee's own recordings, a manager's team, or the whole organization. Every answer is
 * checked; an unexpected shape fails closed with UnexpectedResponseError. There is no mock fallback.
 */

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isText = (value: unknown): value is string => typeof value === "string";

function list<T>(value: unknown, parse: (item: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value)) {
    throw new UnexpectedResponseError();
  }
  return value.map((item) => parse(record(item)));
}

export async function getDashboardStats(): Promise<ApiDashboardStats> {
  const stats = record(record(await authorizedRequest<unknown>("/api/dashboard/stats")).stats);
  const totals = record(stats.totals);
  const analysis = record(stats.analysis);
  const employees = stats.employees === null ? null : record(stats.employees);
  const scope = stats.scope;
  if (
    (scope !== "own" && scope !== "team" && scope !== "organization") ||
    !isCount(totals.recordings) ||
    !isCount(totals.uploaded) ||
    !isCount(totals.failed) ||
    !isCount(totals.uploading) ||
    !isCount(analysis.pending) ||
    !isCount(analysis.analysed) ||
    (employees !== null && (!isCount(employees.total) || !isCount(employees.active)))
  ) {
    throw new UnexpectedResponseError();
  }
  return {
    scope,
    totals: { recordings: totals.recordings, uploaded: totals.uploaded, failed: totals.failed, uploading: totals.uploading },
    employees: employees === null ? null : { total: employees.total as number, active: employees.active as number },
    analysis: { pending: analysis.pending, analysed: analysis.analysed },
    byEmployee: list(stats.byEmployee, (item) => {
      if (!isText(item.employeeId) || !isText(item.employeeCode) || !isText(item.fullName) || !isCount(item.recordings)) {
        throw new UnexpectedResponseError();
      }
      return { employeeId: item.employeeId, employeeCode: item.employeeCode, fullName: item.fullName, recordings: item.recordings };
    }),
    byCategory: list(stats.byCategory, (item) => {
      if (!isText(item.categoryId) || !isText(item.name) || !isCount(item.recordings)) {
        throw new UnexpectedResponseError();
      }
      return { categoryId: item.categoryId, name: item.name, recordings: item.recordings };
    }),
    byDay: list(stats.byDay, (item) => {
      if (!isText(item.date) || !isCount(item.recordings)) {
        throw new UnexpectedResponseError();
      }
      return { date: item.date, recordings: item.recordings };
    }),
  };
}
