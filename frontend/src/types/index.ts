export type OrganizationStatus = "Active" | "Inactive";
export type RecordingStatus = "Uploaded" | "Validating" | "Queued" | "Transcribing" | "Analysing" | "Completed" | "Failed";

export interface Organization {
  id: string;
  name: string;
  code: string;
  employees: number;
  status: OrganizationStatus;
  createdAt: string;
}

export interface Employee {
  id: string;
  name: string;
  email: string;
  department: string;
  manager: string;
  status: "Active" | "Inactive";
}

/** A department as returned by GET /api/departments (Day 2, C6). */
export interface ApiDepartment {
  departmentId: string;
  name: string;
  description: string | null;
  status: "active" | "inactive";
  createdAt: string;
}

export type EmployeeRoleCode = "EMPLOYEE" | "MANAGER";

/** An employee as returned by GET /api/employees (Day 2, C7). Never contains a password or hash. */
export interface ApiEmployee {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  email: string | null;
  roleCode: string | null;
  accountStatus: "active" | "inactive" | "suspended" | null;
  employmentStatus: "active" | "inactive";
  designation: string | null;
  /** YYYY-MM-DD */
  joiningDate: string | null;
  department: { departmentId: string; name: string } | null;
  manager: { employeeId: string; fullName: string } | null;
  /** False for administrator logins and for the signed-in user's own record. */
  manageable: boolean;
}

/** POST /api/employees body. */
export interface NewEmployeeInput {
  fullName: string;
  email: string;
  employeeCode: string;
  password: string;
  roleCode: EmployeeRoleCode;
  departmentId: string | null;
  managerEmployeeId: string | null;
  designation: string | null;
  joiningDate: string | null;
}

/** PATCH /api/employees/:employeeId body: only the fields that changed; null clears a value. */
export interface EmployeeChangesInput {
  fullName?: string;
  departmentId?: string | null;
  managerEmployeeId?: string | null;
  designation?: string | null;
  joiningDate?: string | null;
}

export interface Recording {
  id: string;
  customer: string;
  employee: string;
  date: string;
  duration: string;
  fileStatus: "Ready" | "Validating" | "Failed";
  processing: RecordingStatus;
  category: string;
}
