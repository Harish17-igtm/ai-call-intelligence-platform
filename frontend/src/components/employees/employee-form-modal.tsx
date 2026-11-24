"use client";

import { useState, type FormEvent } from "react";
import type { ApiDepartment, ApiEmployee, EmployeeChangesInput, EmployeeRoleCode, NewEmployeeInput } from "@/types";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { ConfirmationDialog, Modal } from "@/components/ui/modal";
import { PasswordInput } from "@/components/ui/password-input";
import { describeRequestError } from "@/services/api";
import { createEmployee, updateEmployee } from "@/services/employees";

/**
 * Add / edit employee dialog (Day 2, C8). Mount it only while it is open: every open starts with
 * fresh fields.
 *
 * The browser checks the same limits as the server (backend employees.validation.ts) so mistakes
 * are shown next to the field, but the server remains the authority. Passwords are kept only in
 * this component's memory and are cleared after every submit attempt. Editing sends only the
 * fields that changed; role, email, employee code and password cannot be changed here.
 */

const FULL_NAME_MAX = 150;
const EMAIL_MAX = 255;
const EMPLOYEE_CODE_MAX = 50;
const DESIGNATION_MAX = 100;
const PASSWORD_MIN_CHARACTERS = 12;
const PASSWORD_MAX_BYTES = 1024;
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const PRINTABLE_ASCII_WITHOUT_SPACE = /^[!-~]+$/;

type Field =
  | "fullName"
  | "email"
  | "employeeCode"
  | "password"
  | "confirmPassword"
  | "roleCode"
  | "departmentId"
  | "managerEmployeeId"
  | "designation"
  | "joiningDate";
type FieldErrors = Partial<Record<Field, string>>;

interface FormValues {
  fullName: string;
  email: string;
  employeeCode: string;
  password: string;
  confirmPassword: string;
  roleCode: EmployeeRoleCode;
  departmentId: string;
  managerEmployeeId: string;
  designation: string;
  joiningDate: string;
}

function initialValues(employee: ApiEmployee | null): FormValues {
  return {
    fullName: employee?.fullName ?? "",
    email: employee?.email ?? "",
    employeeCode: employee?.employeeCode ?? "",
    password: "",
    confirmPassword: "",
    roleCode: employee?.roleCode === "MANAGER" ? "MANAGER" : "EMPLOYEE",
    departmentId: employee?.department?.departmentId ?? "",
    managerEmployeeId: employee?.manager?.employeeId ?? "",
    designation: employee?.designation ?? "",
    joiningDate: employee?.joiningDate ?? "",
  };
}

function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1900 || year > 2100) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validate(values: FormValues, creating: boolean): FieldErrors {
  const errors: FieldErrors = {};
  const fullName = values.fullName.trim();
  if (fullName === "" || fullName.length > FULL_NAME_MAX || CONTROL_CHARACTER.test(fullName)) {
    errors.fullName = `Enter a full name of 1 to ${FULL_NAME_MAX} characters.`;
  }
  const designation = values.designation.trim();
  if (designation.length > DESIGNATION_MAX || CONTROL_CHARACTER.test(designation)) {
    errors.designation = `The designation can have at most ${DESIGNATION_MAX} characters.`;
  }
  if (values.joiningDate !== "" && !isValidDate(values.joiningDate)) {
    errors.joiningDate = "Enter a valid date between 1900 and 2100.";
  }
  if (!creating) {
    return errors;
  }
  const email = values.email.trim().toLowerCase();
  const at = email.indexOf("@");
  if (
    email.length === 0 ||
    email.length > EMAIL_MAX ||
    !PRINTABLE_ASCII_WITHOUT_SPACE.test(email) ||
    at <= 0 ||
    at !== email.lastIndexOf("@") ||
    at === email.length - 1
  ) {
    errors.email = "Enter a valid email address (one @, no spaces).";
  }
  const code = values.employeeCode.trim();
  if (code === "" || code.length > EMPLOYEE_CODE_MAX || /\s/.test(code) || CONTROL_CHARACTER.test(code)) {
    errors.employeeCode = `Enter an employee code of 1 to ${EMPLOYEE_CODE_MAX} characters, without spaces.`;
  }
  if ([...values.password].length < PASSWORD_MIN_CHARACTERS) {
    errors.password = `The initial password must have at least ${PASSWORD_MIN_CHARACTERS} characters.`;
  } else if (new TextEncoder().encode(values.password).length > PASSWORD_MAX_BYTES) {
    errors.password = "The initial password is too long.";
  }
  if (values.confirmPassword !== values.password) {
    errors.confirmPassword = "The two passwords are not the same.";
  }
  return errors;
}

/** The fields that differ from the employee's current values; null clears a value. */
function changesFrom(employee: ApiEmployee, values: FormValues): EmployeeChangesInput {
  const changes: EmployeeChangesInput = {};
  const fullName = values.fullName.trim();
  if (fullName !== employee.fullName) {
    changes.fullName = fullName;
  }
  const departmentId = values.departmentId === "" ? null : values.departmentId;
  if (departmentId !== (employee.department?.departmentId ?? null)) {
    changes.departmentId = departmentId;
  }
  const managerEmployeeId = values.managerEmployeeId === "" ? null : values.managerEmployeeId;
  if (managerEmployeeId !== (employee.manager?.employeeId ?? null)) {
    changes.managerEmployeeId = managerEmployeeId;
  }
  const designation = values.designation.trim() === "" ? null : values.designation.trim();
  if (designation !== employee.designation) {
    changes.designation = designation;
  }
  const joiningDate = values.joiningDate === "" ? null : values.joiningDate;
  if (joiningDate !== employee.joiningDate) {
    changes.joiningDate = joiningDate;
  }
  return changes;
}

export function EmployeeFormModal({
  employee,
  departments,
  managers,
  onClose,
  onSaved,
}: {
  /** null: add a new employee. Otherwise: edit this employee. */
  employee: ApiEmployee | null;
  /** Active departments that can be assigned. */
  departments: ApiDepartment[];
  /** Active MANAGER employees that can be assigned. */
  managers: ApiEmployee[];
  onClose: () => void;
  onSaved: (employee: ApiEmployee, created: boolean) => void;
}) {
  const creating = employee === null;
  const [values, setValues] = useState<FormValues>(() => initialValues(employee));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [initial] = useState<FormValues>(() => initialValues(employee));

  const set = (field: keyof FormValues) => (event: { target: { value: string } }) => {
    const value = event.target.value;
    setValues((current) => ({ ...current, [field]: value }));
  };

  // Keep the current department and manager selectable even when they are no longer available,
  // so the form shows the real value and does not clear it by accident.
  const departmentOptions = [...departments];
  if (employee?.department && !departments.some((item) => item.departmentId === employee.department?.departmentId)) {
    departmentOptions.push({
      departmentId: employee.department.departmentId,
      name: `${employee.department.name} (inactive)`,
      description: null,
      status: "inactive",
      createdAt: "",
    });
  }
  const managerOptions = managers
    .filter((manager) => manager.employeeId !== employee?.employeeId)
    .map((manager) => ({ employeeId: manager.employeeId, label: `${manager.fullName} (${manager.employeeCode})` }));
  if (employee?.manager && !managerOptions.some((option) => option.employeeId === employee.manager?.employeeId)) {
    managerOptions.push({ employeeId: employee.manager.employeeId, label: `${employee.manager.fullName} (not available)` });
  }

  const dirty = JSON.stringify({ ...values, password: "", confirmPassword: "" }) !==
    JSON.stringify({ ...initial, password: "", confirmPassword: "" }) || values.password !== "" || values.confirmPassword !== "";

  function requestClose() {
    if (submitting) {
      return;
    }
    if (dirty) {
      setConfirmDiscard(true);
    } else {
      onClose();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const found = validate(values, creating);
    setErrors(found);
    setFormError("");
    if (Object.keys(found).length > 0) {
      return;
    }

    let request: Promise<ApiEmployee>;
    if (creating) {
      const input: NewEmployeeInput = {
        fullName: values.fullName.trim(),
        email: values.email.trim().toLowerCase(),
        employeeCode: values.employeeCode.trim(),
        password: values.password,
        roleCode: values.roleCode,
        departmentId: values.departmentId === "" ? null : values.departmentId,
        managerEmployeeId: values.managerEmployeeId === "" ? null : values.managerEmployeeId,
        designation: values.designation.trim() === "" ? null : values.designation.trim(),
        joiningDate: values.joiningDate === "" ? null : values.joiningDate,
      };
      request = createEmployee(input);
    } else {
      const changes = changesFrom(employee, values);
      if (Object.keys(changes).length === 0) {
        setFormError("Nothing has changed.");
        return;
      }
      request = updateEmployee(employee.employeeId, changes);
    }

    setSubmitting(true);
    // The passwords leave the form now; they are never kept after an attempt.
    setValues((current) => ({ ...current, password: "", confirmPassword: "" }));
    try {
      const saved = await request;
      onSaved(saved, creating);
    } catch (failure: unknown) {
      setFormError(describeRequestError(failure));
      setSubmitting(false);
    }
  }

  return (
    <>
      <Modal
        open
        title={creating ? "Add employee" : "Edit employee"}
        description={
          creating
            ? "Creates the employee and their sign-in account. Share the initial password with them privately."
            : "Role, email, employee code and password cannot be changed here."
        }
        onClose={requestClose}
      >
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <Input
            label="Full name"
            name="fullName"
            id="employee-fullName"
            value={values.fullName}
            onChange={set("fullName")}
            maxLength={FULL_NAME_MAX}
            autoComplete="off"
            error={errors.fullName}
          />
          {creating ? (
            <>
              <Input
                label="Email"
                name="email"
                id="employee-email"
                type="email"
                value={values.email}
                onChange={set("email")}
                maxLength={EMAIL_MAX}
                autoComplete="off"
                error={errors.email}
              />
              <Input
                label="Employee code"
                name="employeeCode"
                id="employee-code"
                value={values.employeeCode}
                onChange={set("employeeCode")}
                maxLength={EMPLOYEE_CODE_MAX}
                autoComplete="off"
                placeholder="e.g. EMP-001"
                error={errors.employeeCode}
              />
              <Select label="Role" name="roleCode" id="employee-role" value={values.roleCode} onChange={set("roleCode")} error={errors.roleCode}>
                <option value="EMPLOYEE">Employee</option>
                <option value="MANAGER">Manager</option>
              </Select>
              <div className="grid gap-1.5">
                <PasswordInput
                  label="Initial password"
                  id="employee-password"
                  name="password"
                  value={values.password}
                  onChange={set("password")}
                  autoComplete="new-password"
                  aria-invalid={Boolean(errors.password)}
                  aria-describedby={errors.password ? "employee-password-error" : undefined}
                />
                {errors.password && <p id="employee-password-error" className="text-sm text-red-600">{errors.password}</p>}
              </div>
              <div className="grid gap-1.5">
                <PasswordInput
                  label="Type the initial password again"
                  id="employee-password-confirm"
                  name="confirmPassword"
                  value={values.confirmPassword}
                  onChange={set("confirmPassword")}
                  autoComplete="new-password"
                  aria-invalid={Boolean(errors.confirmPassword)}
                  aria-describedby={errors.confirmPassword ? "employee-password-confirm-error" : undefined}
                />
                {errors.confirmPassword && (
                  <p id="employee-password-confirm-error" className="text-sm text-red-600">{errors.confirmPassword}</p>
                )}
              </div>
            </>
          ) : (
            <dl className="grid gap-3 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-slate-500">Employee code</dt>
                <dd className="mt-1 font-medium text-slate-800">{employee.employeeCode}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Email</dt>
                <dd className="mt-1 break-all font-medium text-slate-800">{employee.email ?? "No sign-in account"}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Role</dt>
                <dd className="mt-1 font-medium text-slate-800">{employee.roleCode === "MANAGER" ? "Manager" : employee.roleCode === "EMPLOYEE" ? "Employee" : "None"}</dd>
              </div>
            </dl>
          )}
          <Select
            label="Department (optional)"
            name="departmentId"
            id="employee-department"
            value={values.departmentId}
            onChange={set("departmentId")}
            error={errors.departmentId}
          >
            <option value="">No department</option>
            {departmentOptions.map((department) => (
              <option key={department.departmentId} value={department.departmentId}>
                {department.name}
              </option>
            ))}
          </Select>
          <Select
            label="Reporting manager (optional)"
            name="managerEmployeeId"
            id="employee-manager"
            value={values.managerEmployeeId}
            onChange={set("managerEmployeeId")}
            error={errors.managerEmployeeId}
          >
            <option value="">No manager</option>
            {managerOptions.map((manager) => (
              <option key={manager.employeeId} value={manager.employeeId}>
                {manager.label}
              </option>
            ))}
          </Select>
          <Input
            label="Designation (optional)"
            name="designation"
            id="employee-designation"
            value={values.designation}
            onChange={set("designation")}
            maxLength={DESIGNATION_MAX}
            autoComplete="off"
            error={errors.designation}
          />
          <Input
            label="Joining date (optional)"
            name="joiningDate"
            id="employee-joiningDate"
            type="date"
            min="1900-01-01"
            max="2100-12-31"
            value={values.joiningDate}
            onChange={set("joiningDate")}
            error={errors.joiningDate}
          />
          {formError && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              {formError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={requestClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              {creating ? "Add employee" : "Save changes"}
            </Button>
          </div>
        </form>
      </Modal>
      <ConfirmationDialog
        open={confirmDiscard}
        title="Discard your changes?"
        message="The details you entered in this form will be lost."
        confirmLabel="Discard"
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={onClose}
      />
    </>
  );
}
