/**
 * Request validation for the departments API (Day 2, C6), with strict Zod schemas: unknown
 * fields are rejected, text is trimmed, and limits follow the database (departments.department_name
 * is VARCHAR(150), migration 004) and owner decision N4 (description at most 500 characters).
 */
import { z } from 'zod';

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

/** Trimmed text of 1..max characters, well-formed, without control characters. */
export const trimmedText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => value.isWellFormed() && !CONTROL_CHARACTER.test(value));

export const DEPARTMENT_NAME_MAX_LENGTH = 150;
export const DEPARTMENT_DESCRIPTION_MAX_LENGTH = 500;

/** POST /api/departments body. A blank description is rejected; send null to leave it empty. */
export const createDepartmentSchema = z.strictObject({
  name: trimmedText(DEPARTMENT_NAME_MAX_LENGTH),
  description: trimmedText(DEPARTMENT_DESCRIPTION_MAX_LENGTH).nullable().optional(),
});

export type CreateDepartmentBody = z.infer<typeof createDepartmentSchema>;
