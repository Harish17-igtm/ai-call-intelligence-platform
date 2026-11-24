/**
 * Departments service (Day 2, C6): list and create the departments of the signed-in user's
 * organization.
 *
 * Every query runs in withTenantTransaction with the authenticated tenant context, so
 * Row-Level Security limits it to that organization (migration 012). The organization id
 * written into new rows also comes only from that context, never from the request. The explicit
 * organization condition in the list query repeats what RLS already enforces.
 *
 * Only the listed columns are read or written. Rows are validated before they are returned;
 * an unexpected row shape fails closed.
 */
import { isUniqueViolation } from '../../common/postgres-errors.js';
import { type AuthenticatedTenantContext, withTenantTransaction } from '../../database/connection.js';

/** At most this many departments are returned (owner decision D2-8: no pagination). */
export const MAX_DEPARTMENTS = 500;

export const LIST_DEPARTMENTS_SQL =
  'SELECT department_id, department_name, description, status, created_at ' +
  'FROM public.departments WHERE organization_id = $1 ' +
  `ORDER BY lower(department_name), department_id LIMIT ${String(MAX_DEPARTMENTS)}`;

export const INSERT_DEPARTMENT_SQL =
  'INSERT INTO public.departments (organization_id, department_name, description) ' +
  'VALUES ($1, $2, $3) ' +
  'RETURNING department_id, department_name, description, status, created_at';

export interface Department {
  readonly departmentId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: 'active' | 'inactive';
  /** ISO 8601 timestamp. */
  readonly createdAt: string;
}

export interface NewDepartment {
  readonly name: string;
  readonly description: string | null;
}

/** A department with the same name (ignoring upper/lower case) already exists in the organization. */
export class DuplicateDepartmentError extends Error {
  constructor() {
    super('A department with this name already exists.');
    this.name = 'DuplicateDepartmentError';
  }
}

/** The database returned a row in an unexpected shape. Contains no row data. */
export class UnexpectedDepartmentRowError extends Error {
  constructor() {
    super('The department data could not be read.');
    this.name = 'UnexpectedDepartmentRowError';
  }
}

function toDepartment(row: Readonly<Record<string, unknown>>): Department {
  const departmentId = row['department_id'];
  const name = row['department_name'];
  const description = row['description'];
  const status = row['status'];
  const createdAt = row['created_at'];
  if (
    typeof departmentId !== 'string' ||
    typeof name !== 'string' ||
    (description !== null && typeof description !== 'string') ||
    (status !== 'active' && status !== 'inactive') ||
    !(createdAt instanceof Date) ||
    Number.isNaN(createdAt.getTime())
  ) {
    throw new UnexpectedDepartmentRowError();
  }
  return { departmentId, name, description, status, createdAt: createdAt.toISOString() };
}

export async function listDepartments(context: AuthenticatedTenantContext): Promise<Department[]> {
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(LIST_DEPARTMENTS_SQL, [context.organizationId]);
    return result.rows;
  });
  return rows.map(toDepartment);
}

export async function createDepartment(context: AuthenticatedTenantContext, input: NewDepartment): Promise<Department> {
  let rows: readonly Record<string, unknown>[];
  try {
    rows = await withTenantTransaction(context, async (client) => {
      const result = await client.query(INSERT_DEPARTMENT_SQL, [context.organizationId, input.name, input.description]);
      return result.rows;
    });
  } catch (error: unknown) {
    if (isUniqueViolation(error)) {
      throw new DuplicateDepartmentError();
    }
    throw error;
  }
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    throw new UnexpectedDepartmentRowError();
  }
  return toDepartment(row);
}
