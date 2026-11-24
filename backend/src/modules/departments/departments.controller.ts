/**
 * Departments API handlers (Day 2, C6). They run after authenticate, requireTenantContext and
 * requireRoles('COMPANY_ADMIN') (src/routes/departments.routes.ts).
 *
 * Answers:
 * - 200 { departments: Department[] } and 201 { department: Department };
 * - 400 BAD_REQUEST for an invalid body (fixed message, no details);
 * - 409 CONFLICT for a duplicate department name;
 * - 503 when the database cannot be used (the same convention as GET /api/auth/me).
 * The organization is never taken from the request.
 */
import type { RequestHandler } from 'express';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import { type Department, DuplicateDepartmentError, createDepartment, listDepartments } from './departments.service.js';
import { createDepartmentSchema } from './departments.validation.js';

export const INVALID_DEPARTMENT_MESSAGE = 'The department details are not valid.';
export const DUPLICATE_DEPARTMENT_MESSAGE = 'A department with this name already exists.';

/** GET /api/departments */
export const listDepartmentsHandler: RequestHandler = async (req, res, next) => {
  const context = getTenantContext(req);
  let departments: Department[];
  try {
    departments = await listDepartments(context);
  } catch {
    next(new ServiceUnavailableError());
    return;
  }
  res.status(200).json({ departments });
};

/** POST /api/departments */
export const createDepartmentHandler: RequestHandler = async (req, res, next) => {
  const parsed = createDepartmentSchema.safeParse(req.body);
  if (!parsed.success) {
    next(new HttpError(400, 'BAD_REQUEST', INVALID_DEPARTMENT_MESSAGE));
    return;
  }
  const context = getTenantContext(req);
  let department: Department;
  try {
    department = await createDepartment(context, {
      name: parsed.data.name,
      description: parsed.data.description ?? null,
    });
  } catch (error: unknown) {
    if (error instanceof DuplicateDepartmentError) {
      next(new HttpError(409, 'CONFLICT', DUPLICATE_DEPARTMENT_MESSAGE));
      return;
    }
    next(new ServiceUnavailableError());
    return;
  }
  res.status(201).json({ department });
};
