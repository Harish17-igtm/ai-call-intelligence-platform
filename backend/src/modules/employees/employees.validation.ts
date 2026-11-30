/**
 * Request validation for the employees API (Day 2, C7), with strict Zod schemas: unknown fields
 * (for example roleId, status, organizationId or a password hash) are rejected.
 *
 * Limits follow the database (migrations 003 and 005) and the owner decisions:
 * - full name: 1..150 characters (users.full_name and employees.full_name are VARCHAR(150));
 * - email: trimmed and lower-cased as users.email requires; printable ASCII without spaces, exactly
 *   one '@' with text on both sides, at most 255 characters (VARCHAR(255));
 * - employee code: 1..50 characters, no spaces (N4; employees.employee_code is VARCHAR(50));
 * - designation: 1..100 characters (N4; VARCHAR(100));
 * - password: at least 12 characters, at most 1024 bytes (D2-5, the same rule as C4 P4-C);
 * - role: EMPLOYEE or MANAGER only (this API never creates COMPANY_ADMIN or SUPER_ADMIN);
 * - ids: department ids are positive whole numbers written as text; employee ids (managerEmployeeId)
 *   are UUIDs, lower-cased, as the API returns them;
 * - joining date: a real calendar date written YYYY-MM-DD, between 1900 and 2100.
 * Role, email, employee code, password and status cannot be changed by PATCH (D2-3, D2-4).
 */
import { z } from 'zod';
import { isValidEmployeeId, isValidUserId } from '../../common/tenant-identifiers.js';
import { MAX_PASSWORD_BYTES } from '../auth/password.service.js';

export const FULL_NAME_MAX_LENGTH = 150;
export const EMAIL_MAX_LENGTH = 255;
export const EMPLOYEE_CODE_MAX_LENGTH = 50;
export const DESIGNATION_MAX_LENGTH = 100;
export const MIN_PASSWORD_CHARACTERS = 12;
export const EMPLOYEE_ROLE_CODES = ['EMPLOYEE', 'MANAGER'] as const;

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const PRINTABLE_ASCII_WITHOUT_SPACE = /^[!-~]+$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const trimmedText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => value.isWellFormed() && !CONTROL_CHARACTER.test(value));

/** A positive BIGINT written in decimal without sign or leading zeros (the same rule as user ids); departments. */
export const isPositiveId = (value: unknown): value is string => isValidUserId(value);

/** An employee id: a UUID (migration 017). Used for the route parameter and for managerEmployeeId. */
export const isEmployeeId = (value: unknown): value is string => isValidEmployeeId(value);

export function isValidEmail(value: string): boolean {
  if (value.length === 0 || value.length > EMAIL_MAX_LENGTH || !PRINTABLE_ASCII_WITHOUT_SPACE.test(value)) {
    return false;
  }
  const at = value.indexOf('@');
  return at > 0 && at === value.lastIndexOf('@') && at < value.length - 1;
}

export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (match === null) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isAcceptablePassword(value: string): boolean {
  return [...value].length >= MIN_PASSWORD_CHARACTERS && Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES;
}

const positiveId = z.string().refine((value) => isPositiveId(value));
/** Lower-cased so the same employee always has one spelling. */
const employeeId = z
  .string()
  .refine((value) => isEmployeeId(value))
  .transform((value) => value.toLowerCase());
const isoDate = z.string().refine((value) => isValidIsoDate(value));
const email = z.string().trim().toLowerCase().refine((value) => isValidEmail(value));
const employeeCode = z
  .string()
  .trim()
  .min(1)
  .max(EMPLOYEE_CODE_MAX_LENGTH)
  .refine((value) => value.isWellFormed() && !CONTROL_CHARACTER.test(value) && !/\s/.test(value));
/** Never trimmed or changed: the password is used exactly as typed, like at login. */
const password = z.string().refine((value) => isAcceptablePassword(value));

/** POST /api/employees */
export const createEmployeeSchema = z.strictObject({
  fullName: trimmedText(FULL_NAME_MAX_LENGTH),
  email,
  employeeCode,
  password,
  roleCode: z.enum(EMPLOYEE_ROLE_CODES),
  departmentId: positiveId.nullable().optional(),
  managerEmployeeId: employeeId.nullable().optional(),
  designation: trimmedText(DESIGNATION_MAX_LENGTH).nullable().optional(),
  joiningDate: isoDate.nullable().optional(),
});

/** PATCH /api/employees/:employeeId - at least one field; null clears an optional value. */
export const updateEmployeeSchema = z
  .strictObject({
    fullName: trimmedText(FULL_NAME_MAX_LENGTH).optional(),
    departmentId: positiveId.nullable().optional(),
    managerEmployeeId: employeeId.nullable().optional(),
    designation: trimmedText(DESIGNATION_MAX_LENGTH).nullable().optional(),
    joiningDate: isoDate.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0);

/** PATCH /api/employees/:employeeId/deactivate - no body, or an empty JSON object. */
export const deactivateEmployeeSchema = z.strictObject({}).optional();

export type CreateEmployeeBody = z.infer<typeof createEmployeeSchema>;
export type UpdateEmployeeBody = z.infer<typeof updateEmployeeSchema>;
