/**
 * Employees API handlers (Day 2, C7). They run after authenticate, requireTenantContext and
 * requireRoles('COMPANY_ADMIN') (src/routes/employees.routes.ts).
 *
 * Answers use fixed, user-facing messages only:
 * - 200 { employees } / 201 { employee } / 200 { employee };
 * - 400 BAD_REQUEST for an invalid body;
 * - 404 NOT_FOUND for a malformed, unknown or other-organization employee id;
 * - 403 FORBIDDEN for an employee this API may not change (an administrator, or your own record);
 * - 409 CONFLICT for duplicates and for state conflicts (inactive, already inactive, has reports);
 * - 409 LIMIT_EXCEEDED when the plan's employee limit is reached (creating only);
 * - 422 UNPROCESSABLE_ENTITY for a department or manager that is not available;
 * - 503 when the database cannot be used (the same convention as GET /api/auth/me).
 * The organization is never taken from the request, and the request body is never logged.
 */
import type { Request, RequestHandler } from 'express';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import {
  type EmployeeChanges,
  type EmployeeRefusal,
  EmployeeRequestError,
  type EmployeeView,
  createEmployee,
  deactivateEmployee,
  listEmployees,
  updateEmployee,
} from './employees.service.js';
import { normalizeEmployeeId } from '../../common/tenant-identifiers.js';
import { createEmployeeSchema, deactivateEmployeeSchema, updateEmployeeSchema } from './employees.validation.js';

export const INVALID_EMPLOYEE_MESSAGE = 'The employee details are not valid.';

export const REFUSAL_ANSWERS: Readonly<Record<EmployeeRefusal, { readonly status: number; readonly code: string; readonly message: string }>> = {
  duplicate: { status: 409, code: 'CONFLICT', message: 'An employee with this email or employee code already exists.' },
  invalid_department: { status: 422, code: 'UNPROCESSABLE_ENTITY', message: 'The selected department is not available.' },
  invalid_manager: { status: 422, code: 'UNPROCESSABLE_ENTITY', message: 'The selected manager is not available.' },
  invalid_reference: {
    status: 422,
    code: 'UNPROCESSABLE_ENTITY',
    message: 'The selected department or manager is not available.',
  },
  not_found: { status: 404, code: 'NOT_FOUND', message: 'The employee was not found.' },
  not_manageable: { status: 403, code: 'FORBIDDEN', message: 'This employee cannot be changed here.' },
  inactive: { status: 409, code: 'CONFLICT', message: 'This employee is inactive.' },
  already_inactive: { status: 409, code: 'CONFLICT', message: 'This employee is already inactive.' },
  has_reports: { status: 409, code: 'CONFLICT', message: "Reassign this manager's team members before deactivating." },
  limit_reached: {
    status: 409,
    code: 'LIMIT_EXCEEDED',
    message: "Your plan's employee limit has been reached. Please contact your platform administrator.",
  },
};

const refusal = (reason: EmployeeRefusal): HttpError => {
  const answer = REFUSAL_ANSWERS[reason];
  return new HttpError(answer.status, answer.code, answer.message);
};

/** Expected refusals keep their own answer; anything else means the database could not be used. */
const answerFor = (error: unknown): Error =>
  error instanceof EmployeeRequestError ? refusal(error.reason) : new ServiceUnavailableError();

const badRequest = (): HttpError => new HttpError(400, 'BAD_REQUEST', INVALID_EMPLOYEE_MESSAGE);

/** The :employeeId path value (a UUID, lower-cased), or null when it is not one (answered like an unknown id). */
function employeeIdFrom(req: Request): string | null {
  return normalizeEmployeeId(req.params['employeeId']);
}

/** GET /api/employees */
export const listEmployeesHandler: RequestHandler = async (req, res, next) => {
  const context = getTenantContext(req);
  let employees: EmployeeView[];
  try {
    employees = await listEmployees(context);
  } catch (error: unknown) {
    next(answerFor(error));
    return;
  }
  res.status(200).json({ employees });
};

/** POST /api/employees */
export const createEmployeeHandler: RequestHandler = async (req, res, next) => {
  const parsed = createEmployeeSchema.safeParse(req.body);
  if (!parsed.success) {
    next(badRequest());
    return;
  }
  const context = getTenantContext(req);
  const body = parsed.data;
  let employee: EmployeeView;
  try {
    employee = await createEmployee(context, {
      fullName: body.fullName,
      email: body.email,
      employeeCode: body.employeeCode,
      password: body.password,
      roleCode: body.roleCode,
      departmentId: body.departmentId ?? null,
      managerEmployeeId: body.managerEmployeeId ?? null,
      designation: body.designation ?? null,
      joiningDate: body.joiningDate ?? null,
    });
  } catch (error: unknown) {
    next(answerFor(error));
    return;
  }
  res.status(201).json({ employee });
};

/** PATCH /api/employees/:employeeId */
export const updateEmployeeHandler: RequestHandler = async (req, res, next) => {
  const employeeId = employeeIdFrom(req);
  if (employeeId === null) {
    next(refusal('not_found'));
    return;
  }
  const parsed = updateEmployeeSchema.safeParse(req.body);
  if (!parsed.success) {
    next(badRequest());
    return;
  }
  const context = getTenantContext(req);
  // Only the keys the client sent are passed on, so "absent" and "null" stay different.
  const changes: EmployeeChanges = parsed.data;
  let employee: EmployeeView;
  try {
    employee = await updateEmployee(context, employeeId, changes);
  } catch (error: unknown) {
    next(answerFor(error));
    return;
  }
  res.status(200).json({ employee });
};

/** PATCH /api/employees/:employeeId/deactivate */
export const deactivateEmployeeHandler: RequestHandler = async (req, res, next) => {
  const employeeId = employeeIdFrom(req);
  if (employeeId === null) {
    next(refusal('not_found'));
    return;
  }
  if (!deactivateEmployeeSchema.safeParse(req.body).success) {
    next(badRequest());
    return;
  }
  const context = getTenantContext(req);
  let employee: EmployeeView;
  try {
    employee = await deactivateEmployee(context, employeeId);
  } catch (error: unknown) {
    next(answerFor(error));
    return;
  }
  res.status(200).json({ employee });
};
