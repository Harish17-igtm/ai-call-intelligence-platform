/**
 * Employees service (Day 2, C7): list, create (with a login), edit and deactivate the employees
 * of the signed-in administrator's organization.
 *
 * Tenant safety: every statement runs in withTenantTransaction with the authenticated tenant
 * context, so Row-Level Security limits it to that organization (migration 012). The
 * organization id in every statement also comes only from that context. A department or manager
 * of another organization is invisible here and is refused like a missing one; the composite
 * foreign keys of migration 005 refuse it again at the database level.
 *
 * Owner decisions applied: D2-2 (a manager must be an active employee whose login role is MANAGER;
 * no self-management and no reporting cycles), D2-3/D2-4 (role, email, employee code and password
 * are never changed after creation), D2-5 (the password is hashed with the existing Argon2id
 * service before the transaction starts), D2-6 (deactivation sets the employee AND the login to
 * inactive; refused for your own record and while the employee still has active direct reports),
 * D2-7 (only active departments can be assigned), N5 (inactive employees cannot be edited).
 *
 * Only fixed column lists are used. The password hash is written once, at creation, and never
 * read, returned or logged. Every write takes a per-organization transaction lock, so duplicate
 * and hierarchy checks cannot race each other; the unique indexes remain the final guard.
 */
import { isForeignKeyViolation, isUniqueViolation } from '../../common/postgres-errors.js';
import {
  type AuthenticatedTenantContext,
  type TransactionQueryClient,
  withTenantTransaction,
} from '../../database/connection.js';
import { hashPassword } from '../auth/password.service.js';

/** At most this many employees are listed (owner decision D2-8: no pagination). */
export const MAX_EMPLOYEES = 500;

/** Reporting chains longer than this are refused instead of being followed further. */
export const MAX_CHAIN_DEPTH = 100;

/** Login roles whose employee records this API may change. */
export const MANAGEABLE_ROLE_CODES: ReadonlySet<string> = new Set(['EMPLOYEE', 'MANAGER']);

const LOCK_KEY_PREFIX = 'employees.write:';

// ---------------------------------------------------------------------------
// Fixed SQL (every value is a bound parameter)
// ---------------------------------------------------------------------------

export const LOCK_SQL = 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))';

const VIEW_SELECT =
  'SELECT e.employee_id, e.employee_code, e.full_name, e.designation, ' +
  "to_char(e.joining_date, 'YYYY-MM-DD') AS joining_date, e.employment_status, e.user_id, " +
  'u.email, u.status AS account_status, r.role_code, ' +
  'd.department_id, d.department_name, ' +
  'm.employee_id AS manager_employee_id, m.full_name AS manager_full_name ' +
  'FROM public.employees e ' +
  'LEFT JOIN public.users u ON u.user_id = e.user_id ' +
  'LEFT JOIN public.roles r ON r.role_id = u.role_id ' +
  'LEFT JOIN public.departments d ON d.department_id = e.department_id ' +
  'LEFT JOIN public.employees m ON m.employee_id = e.manager_employee_id ';

export const LIST_EMPLOYEES_SQL =
  VIEW_SELECT +
  `WHERE e.organization_id = $1 ORDER BY lower(e.full_name), e.employee_id LIMIT ${String(MAX_EMPLOYEES)}`;

export const EMPLOYEE_VIEW_SQL = VIEW_SELECT + 'WHERE e.organization_id = $1 AND e.employee_id = $2';

export const ROLE_ID_SQL = 'SELECT role_id FROM public.roles WHERE role_code = $1';

export const ACTIVE_DEPARTMENT_SQL =
  "SELECT 1 AS ok FROM public.departments WHERE organization_id = $1 AND department_id = $2 AND status = 'active'";

export const ELIGIBLE_MANAGER_SQL =
  'SELECT 1 AS ok FROM public.employees m ' +
  'JOIN public.users mu ON mu.user_id = m.user_id ' +
  'JOIN public.roles mr ON mr.role_id = mu.role_id ' +
  "WHERE m.organization_id = $1 AND m.employee_id = $2 AND m.employment_status = 'active' " +
  "AND mu.status = 'active' AND mr.role_code = 'MANAGER'";

/** Email and employee code are both login identifiers: neither may equal an existing one. */
export const IDENTIFIERS_TAKEN_SQL =
  'SELECT (EXISTS (SELECT 1 FROM public.users WHERE organization_id = $1 AND lower(email) IN (lower($2), lower($3))) ' +
  'OR EXISTS (SELECT 1 FROM public.employees WHERE organization_id = $1 ' +
  'AND lower(employee_code) IN (lower($2), lower($3)))) AS taken';

/**
 * Plan limit on employees (design: docs/SUPER_ADMIN/limit-enforcement-design.md, phase 1). The organization's current subscription
 * (one at most: unique index uq_organization_subscriptions_one_current) and the number of ACTIVE employees, read in the same
 * transaction that holds the organization lock. No row = no subscription = unlimited; max_employees NULL = unlimited.
 * The tenant role may only read organization_subscriptions (migration 012), and RLS limits it to its own organization.
 */
export const EMPLOYEE_LIMIT_SQL =
  'SELECT s.max_employees, ' +
  "(SELECT count(*) FROM public.employees e WHERE e.organization_id = $1 AND e.employment_status = 'active') AS active_employees " +
  'FROM public.organization_subscriptions s ' +
  "WHERE s.organization_id = $1 AND s.status IN ('trial', 'active', 'suspended')";

export const INSERT_USER_SQL =
  'INSERT INTO public.users (organization_id, role_id, full_name, email, password_hash, status) ' +
  "VALUES ($1, $2, $3, $4, $5, 'active') RETURNING user_id";

export const INSERT_EMPLOYEE_SQL =
  'INSERT INTO public.employees (organization_id, user_id, employee_code, full_name, department_id, ' +
  'manager_employee_id, designation, joining_date, employment_status) ' +
  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active') RETURNING employee_id";

export const LOCK_TARGET_SQL =
  'SELECT e.employee_id, e.user_id, e.employment_status, r.role_code ' +
  'FROM public.employees e ' +
  'LEFT JOIN public.users u ON u.user_id = e.user_id ' +
  'LEFT JOIN public.roles r ON r.role_id = u.role_id ' +
  'WHERE e.organization_id = $1 AND e.employee_id = $2 FOR UPDATE OF e';

/** True when the target already appears above the proposed manager, or the chain is too long. */
export const MANAGER_CHAIN_SQL =
  'WITH RECURSIVE chain(employee_id, manager_employee_id, depth) AS (' +
  'SELECT employee_id, manager_employee_id, 1 FROM public.employees WHERE organization_id = $1 AND employee_id = $2 ' +
  'UNION ALL ' +
  'SELECT e.employee_id, e.manager_employee_id, c.depth + 1 FROM public.employees e ' +
  `JOIN chain c ON e.employee_id = c.manager_employee_id WHERE e.organization_id = $1 AND c.depth < ${String(MAX_CHAIN_DEPTH)}) ` +
  'SELECT (EXISTS (SELECT 1 FROM chain WHERE employee_id = $3) ' +
  `OR EXISTS (SELECT 1 FROM chain WHERE depth >= ${String(MAX_CHAIN_DEPTH)})) AS blocked`;

/** Changes only the fields whose flag is true; static SQL, no column names from the request. */
export const UPDATE_EMPLOYEE_SQL =
  'UPDATE public.employees SET ' +
  'full_name = CASE WHEN $3::boolean THEN $4 ELSE full_name END, ' +
  'department_id = CASE WHEN $5::boolean THEN $6::bigint ELSE department_id END, ' +
  'manager_employee_id = CASE WHEN $7::boolean THEN $8::uuid ELSE manager_employee_id END, ' +
  'designation = CASE WHEN $9::boolean THEN $10 ELSE designation END, ' +
  'joining_date = CASE WHEN $11::boolean THEN $12::date ELSE joining_date END ' +
  'WHERE organization_id = $1 AND employee_id = $2';

export const UPDATE_USER_NAME_SQL = 'UPDATE public.users SET full_name = $3 WHERE organization_id = $1 AND user_id = $2';

export const ACTIVE_REPORTS_SQL =
  'SELECT EXISTS (SELECT 1 FROM public.employees WHERE organization_id = $1 AND manager_employee_id = $2 ' +
  "AND employment_status = 'active') AS has_reports";

export const DEACTIVATE_EMPLOYEE_SQL =
  "UPDATE public.employees SET employment_status = 'inactive' WHERE organization_id = $1 AND employee_id = $2";

export const DEACTIVATE_USER_SQL = "UPDATE public.users SET status = 'inactive' WHERE organization_id = $1 AND user_id = $2";

// ---------------------------------------------------------------------------
// Types and errors
// ---------------------------------------------------------------------------

export interface EmployeeView {
  readonly employeeId: string;
  readonly employeeCode: string;
  readonly fullName: string;
  readonly email: string | null;
  readonly roleCode: string | null;
  readonly accountStatus: 'active' | 'inactive' | 'suspended' | null;
  readonly employmentStatus: 'active' | 'inactive';
  readonly designation: string | null;
  /** YYYY-MM-DD */
  readonly joiningDate: string | null;
  readonly department: { readonly departmentId: string; readonly name: string } | null;
  readonly manager: { readonly employeeId: string; readonly fullName: string } | null;
  /** False for COMPANY_ADMIN / SUPER_ADMIN logins and for the caller's own record. */
  readonly manageable: boolean;
}

export interface NewEmployee {
  readonly fullName: string;
  /** Already trimmed and lower-cased. */
  readonly email: string;
  readonly employeeCode: string;
  readonly password: string;
  readonly roleCode: 'EMPLOYEE' | 'MANAGER';
  readonly departmentId: string | null;
  readonly managerEmployeeId: string | null;
  readonly designation: string | null;
  readonly joiningDate: string | null;
}

/** Only the present keys are changed; null clears an optional value. */
export interface EmployeeChanges {
  readonly fullName?: string;
  readonly departmentId?: string | null;
  readonly managerEmployeeId?: string | null;
  readonly designation?: string | null;
  readonly joiningDate?: string | null;
}

export type EmployeeRefusal =
  | 'duplicate'
  | 'invalid_department'
  | 'invalid_manager'
  | 'invalid_reference'
  | 'not_found'
  | 'not_manageable'
  | 'inactive'
  | 'already_inactive'
  | 'has_reports'
  | 'limit_reached';

/** An expected refusal; the transaction was rolled back. Contains no request data. */
export class EmployeeRequestError extends Error {
  readonly reason: EmployeeRefusal;

  constructor(reason: EmployeeRefusal) {
    super('The employee request was refused.');
    this.name = 'EmployeeRequestError';
    this.reason = reason;
  }
}

/** The database returned a row in an unexpected shape, or a role row is missing. No row data. */
export class UnexpectedEmployeeDataError extends Error {
  constructor() {
    super('The employee data could not be read.');
    this.name = 'UnexpectedEmployeeDataError';
  }
}

// ---------------------------------------------------------------------------
// Row mapping (fails closed on anything unexpected)
// ---------------------------------------------------------------------------

const optionalString = (value: unknown): value is string | null => value === null || typeof value === 'string';

function isManageable(roleCode: unknown, userId: unknown, callerUserId: string): boolean {
  const roleAllowed = roleCode === null || (typeof roleCode === 'string' && MANAGEABLE_ROLE_CODES.has(roleCode));
  return roleAllowed && userId !== callerUserId;
}

function toEmployeeView(row: Readonly<Record<string, unknown>>, callerUserId: string): EmployeeView {
  const employeeId = row['employee_id'];
  const employeeCode = row['employee_code'];
  const fullName = row['full_name'];
  const designation = row['designation'];
  const joiningDate = row['joining_date'];
  const employmentStatus = row['employment_status'];
  const userId = row['user_id'];
  const email = row['email'];
  const accountStatus = row['account_status'];
  const roleCode = row['role_code'];
  const departmentId = row['department_id'];
  const departmentName = row['department_name'];
  const managerId = row['manager_employee_id'];
  const managerName = row['manager_full_name'];
  if (
    typeof employeeId !== 'string' ||
    typeof employeeCode !== 'string' ||
    typeof fullName !== 'string' ||
    !optionalString(designation) ||
    !optionalString(joiningDate) ||
    (employmentStatus !== 'active' && employmentStatus !== 'inactive') ||
    !optionalString(userId) ||
    !optionalString(email) ||
    (accountStatus !== null && accountStatus !== 'active' && accountStatus !== 'inactive' && accountStatus !== 'suspended') ||
    !optionalString(roleCode) ||
    !optionalString(departmentId) ||
    !optionalString(departmentName) ||
    (departmentId === null) !== (departmentName === null) ||
    !optionalString(managerId) ||
    !optionalString(managerName) ||
    (managerId === null) !== (managerName === null)
  ) {
    throw new UnexpectedEmployeeDataError();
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
    department: departmentId === null || departmentName === null ? null : { departmentId, name: departmentName },
    manager: managerId === null || managerName === null ? null : { employeeId: managerId, fullName: managerName },
    manageable: isManageable(roleCode, userId, callerUserId),
  };
}

function singleString(rows: readonly Record<string, unknown>[], column: string): string {
  const value = rows[0]?.[column];
  if (rows.length !== 1 || typeof value !== 'string') {
    throw new UnexpectedEmployeeDataError();
  }
  return value;
}

// ---------------------------------------------------------------------------
// Steps shared by the writes (all inside one transaction)
// ---------------------------------------------------------------------------

async function lockOrganization(client: TransactionQueryClient, organizationId: string): Promise<void> {
  await client.query(LOCK_SQL, [`${LOCK_KEY_PREFIX}${organizationId}`]);
}

/**
 * Refuses a NEW employee when the plan's employee limit is already reached. Only new work is blocked: nothing is deleted or hidden when
 * a limit is lowered below the current headcount. An unreadable or inconsistent answer fails closed (unexpected data, answered as unavailable).
 */
async function requireEmployeeCapacity(client: TransactionQueryClient, organizationId: string): Promise<void> {
  const result = await client.query(EMPLOYEE_LIMIT_SQL, [organizationId]);
  if (result.rows.length === 0) {
    return; // no current subscription: unlimited
  }
  const row = result.rows[0];
  if (result.rows.length !== 1 || row === undefined) {
    throw new UnexpectedEmployeeDataError();
  }
  const max = row['max_employees'];
  if (max === null) {
    return; // unlimited
  }
  const limit = Number(max);
  const active = Number(row['active_employees']);
  if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(active) || active < 0) {
    throw new UnexpectedEmployeeDataError();
  }
  if (active >= limit) {
    throw new EmployeeRequestError('limit_reached');
  }
}

async function requireActiveDepartment(client: TransactionQueryClient, organizationId: string, departmentId: string): Promise<void> {
  const result = await client.query(ACTIVE_DEPARTMENT_SQL, [organizationId, departmentId]);
  if (result.rows.length !== 1) {
    throw new EmployeeRequestError('invalid_department');
  }
}

async function requireEligibleManager(client: TransactionQueryClient, organizationId: string, managerId: string): Promise<void> {
  const result = await client.query(ELIGIBLE_MANAGER_SQL, [organizationId, managerId]);
  if (result.rows.length !== 1) {
    throw new EmployeeRequestError('invalid_manager');
  }
}

interface LockedTarget {
  readonly userId: string | null;
  readonly employmentStatus: 'active' | 'inactive';
}

/** Locks the employee row; refuses unknown, invisible and unmanageable employees. */
async function lockManageableTarget(
  client: TransactionQueryClient,
  context: AuthenticatedTenantContext,
  employeeId: string,
): Promise<LockedTarget> {
  const result = await client.query(LOCK_TARGET_SQL, [context.organizationId, employeeId]);
  const row = result.rows[0];
  if (result.rows.length === 0 || row === undefined) {
    throw new EmployeeRequestError('not_found');
  }
  const userId = row['user_id'];
  const roleCode = row['role_code'];
  const employmentStatus = row['employment_status'];
  if (
    result.rows.length !== 1 ||
    !optionalString(userId) ||
    !optionalString(roleCode) ||
    (employmentStatus !== 'active' && employmentStatus !== 'inactive')
  ) {
    throw new UnexpectedEmployeeDataError();
  }
  if (!isManageable(roleCode, userId, context.userId)) {
    throw new EmployeeRequestError('not_manageable');
  }
  return { userId, employmentStatus };
}

async function readView(
  client: TransactionQueryClient,
  organizationId: string,
  employeeId: string,
): Promise<Record<string, unknown>> {
  const result = await client.query(EMPLOYEE_VIEW_SQL, [organizationId, employeeId]);
  const row = result.rows[0];
  if (result.rows.length !== 1 || row === undefined) {
    throw new UnexpectedEmployeeDataError();
  }
  return row;
}

/** Turns database constraint errors into the same refusals the checks give. */
function translate(error: unknown): unknown {
  if (error instanceof EmployeeRequestError || error instanceof UnexpectedEmployeeDataError) {
    return error;
  }
  if (isUniqueViolation(error)) {
    return new EmployeeRequestError('duplicate');
  }
  if (isForeignKeyViolation(error)) {
    return new EmployeeRequestError('invalid_reference');
  }
  return error;
}

// ---------------------------------------------------------------------------
// Public operations
// ---------------------------------------------------------------------------

export async function listEmployees(context: AuthenticatedTenantContext): Promise<EmployeeView[]> {
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(LIST_EMPLOYEES_SQL, [context.organizationId]);
    return result.rows;
  });
  return rows.map((row) => toEmployeeView(row, context.userId));
}

export async function createEmployee(context: AuthenticatedTenantContext, input: NewEmployee): Promise<EmployeeView> {
  // Hashed before the transaction, so no row lock is held during the slow hash.
  const passwordHash = await hashPassword(input.password);
  const organizationId = context.organizationId;
  let row: Record<string, unknown>;
  try {
    row = await withTenantTransaction(context, async (client) => {
      await lockOrganization(client, organizationId);

      const role = await client.query(ROLE_ID_SQL, [input.roleCode]);
      const roleId = singleString(role.rows, 'role_id');

      if (input.departmentId !== null) {
        await requireActiveDepartment(client, organizationId, input.departmentId);
      }
      if (input.managerEmployeeId !== null) {
        await requireEligibleManager(client, organizationId, input.managerEmployeeId);
      }

      const identifiers = await client.query(IDENTIFIERS_TAKEN_SQL, [organizationId, input.email, input.employeeCode]);
      if (identifiers.rows[0]?.['taken'] !== false) {
        throw new EmployeeRequestError('duplicate');
      }

      await requireEmployeeCapacity(client, organizationId);

      const user = await client.query(INSERT_USER_SQL, [
        organizationId,
        roleId,
        input.fullName,
        input.email,
        passwordHash,
      ]);
      const userId = singleString(user.rows, 'user_id');

      const employee = await client.query(INSERT_EMPLOYEE_SQL, [
        organizationId,
        userId,
        input.employeeCode,
        input.fullName,
        input.departmentId,
        input.managerEmployeeId,
        input.designation,
        input.joiningDate,
      ]);
      const employeeId = singleString(employee.rows, 'employee_id');

      return readView(client, organizationId, employeeId);
    });
  } catch (error: unknown) {
    throw translate(error);
  }
  return toEmployeeView(row, context.userId);
}

export async function updateEmployee(
  context: AuthenticatedTenantContext,
  employeeId: string,
  changes: EmployeeChanges,
): Promise<EmployeeView> {
  const organizationId = context.organizationId;
  const has = (key: keyof EmployeeChanges): boolean => Object.hasOwn(changes, key);
  let row: Record<string, unknown>;
  try {
    row = await withTenantTransaction(context, async (client) => {
      await lockOrganization(client, organizationId);
      const target = await lockManageableTarget(client, context, employeeId);
      if (target.employmentStatus !== 'active') {
        throw new EmployeeRequestError('inactive');
      }

      const departmentId = changes.departmentId ?? null;
      if (has('departmentId') && departmentId !== null) {
        await requireActiveDepartment(client, organizationId, departmentId);
      }

      const managerId = changes.managerEmployeeId ?? null;
      if (has('managerEmployeeId') && managerId !== null) {
        if (managerId === employeeId) {
          throw new EmployeeRequestError('invalid_manager');
        }
        await requireEligibleManager(client, organizationId, managerId);
        const chain = await client.query(MANAGER_CHAIN_SQL, [organizationId, managerId, employeeId]);
        if (chain.rows[0]?.['blocked'] !== false) {
          throw new EmployeeRequestError('invalid_manager');
        }
      }

      await client.query(UPDATE_EMPLOYEE_SQL, [
        organizationId,
        employeeId,
        has('fullName'),
        changes.fullName ?? null,
        has('departmentId'),
        departmentId,
        has('managerEmployeeId'),
        managerId,
        has('designation'),
        changes.designation ?? null,
        has('joiningDate'),
        changes.joiningDate ?? null,
      ]);

      // The name is stored on both records; keep the login's copy the same.
      if (changes.fullName !== undefined && target.userId !== null) {
        await client.query(UPDATE_USER_NAME_SQL, [organizationId, target.userId, changes.fullName]);
      }

      return readView(client, organizationId, employeeId);
    });
  } catch (error: unknown) {
    throw translate(error);
  }
  return toEmployeeView(row, context.userId);
}

export async function deactivateEmployee(context: AuthenticatedTenantContext, employeeId: string): Promise<EmployeeView> {
  const organizationId = context.organizationId;
  let row: Record<string, unknown>;
  try {
    row = await withTenantTransaction(context, async (client) => {
      await lockOrganization(client, organizationId);
      const target = await lockManageableTarget(client, context, employeeId);
      if (target.employmentStatus !== 'active') {
        throw new EmployeeRequestError('already_inactive');
      }

      const reports = await client.query(ACTIVE_REPORTS_SQL, [organizationId, employeeId]);
      if (reports.rows[0]?.['has_reports'] !== false) {
        throw new EmployeeRequestError('has_reports');
      }

      await client.query(DEACTIVATE_EMPLOYEE_SQL, [organizationId, employeeId]);
      if (target.userId !== null) {
        await client.query(DEACTIVATE_USER_SQL, [organizationId, target.userId]);
      }

      return readView(client, organizationId, employeeId);
    });
  } catch (error: unknown) {
    throw translate(error);
  }
  return toEmployeeView(row, context.userId);
}
