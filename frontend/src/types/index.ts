export type OrganizationStatus = "Active" | "Inactive";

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

/** An active call category or product/service of the organization (Day 3, C11). */
export interface LookupItem {
  id: string;
  name: string;
}

/** A recording as returned by the recordings API (Day 3, C10). Never contains a storage location. */
export interface ApiRecording {
  recordingId: string;
  originalFilename: string;
  /** YYYY-MM-DD */
  recordingDate: string;
  categoryName: string;
  productServiceName: string;
  uploadStatus: "uploading" | "uploaded" | "failed";
  recordingStatus: string | null;
  fileSizeBytes: number | null;
  /** ISO 8601, or null while not uploaded. */
  uploadedAt: string | null;
  createdAt: string;
}

/** The details sent with one upload (POST /api/recordings). */
export interface RecordingUploadInput {
  file: File;
  /** YYYY-MM-DD */
  recordingDate: string;
  categoryId: string;
  productServiceId: string;
  customerReference: string | null;
  callOutcome: string | null;
  consentAccepted: boolean;
}

/** A person on a recording row (Day 4, C13). */
export interface RecordingEmployee {
  employeeId: string;
  employeeCode: string;
  fullName: string;
}

/** A recording as returned by GET /api/recordings (Day 4, C13). Never contains a storage location. */
export interface ApiRecordingRow {
  recordingId: string;
  employee: RecordingEmployee;
  originalFilename: string;
  /** YYYY-MM-DD */
  recordingDate: string;
  categoryName: string;
  productServiceName: string;
  customerReference: string | null;
  callOutcome: string | null;
  uploadStatus: "uploading" | "uploaded" | "failed";
  recordingStatus: string | null;
  /** AI analysis is not built yet: always "pending". */
  analysisStatus: "pending";
  fileSizeBytes: number | null;
  uploadedAt: string | null;
  createdAt: string;
}

/** GET /api/recordings/:recordingId (Day 4, C14). */
export interface ApiRecordingDetail extends ApiRecordingRow {
  description: string | null;
  consentVersion: string;
  consentDeclaredAt: string;
  contentType: string;
  durationSeconds: number | null;
  canPlay: boolean;
}

export interface ApiRecordingPage {
  recordings: ApiRecordingRow[];
  page: number;
  pageSize: number;
  total: number;
}

/** The filters the history page uses; the API supports a few more (category, product). */
export interface RecordingFilters {
  page: number;
  pageSize: number;
  /** YYYY-MM-DD, or "" */
  from: string;
  to: string;
  uploadStatus: "" | "uploading" | "uploaded" | "failed";
  /** A literal substring (at least 2 characters), or "" for no search. */
  search: string;
  /** An employee id to narrow to, or "". Managers and admins only; the server still limits the view. */
  employeeId: string;
  /** "" = the server's default order (call date, newest first). */
  sortBy: "" | "uploadedAt" | "filename";
  /** Only sent together with sortBy. */
  sortDirection: "asc" | "desc";
}

/** One employee choice for the history filter (GET /api/recordings/employee-options). */
export interface RecordingEmployeeOption {
  employeeId: string;
  employeeCode: string;
  fullName: string;
}

/** POST /api/recordings/:recordingId/playback-url (Day 4, C14). The link is short-lived and secret. */
export interface ApiPlayback {
  url: string;
  expiresAt: string;
  expiresInSeconds: number;
  contentType: string;
}

/** GET /api/dashboard/stats (Day 4, C15). */
export interface ApiDashboardStats {
  scope: "own" | "team" | "organization";
  totals: { recordings: number; uploaded: number; failed: number; uploading: number };
  employees: { total: number; active: number } | null;
  analysis: { pending: number; analysed: number };
  byEmployee: { employeeId: string; employeeCode: string; fullName: string; recordings: number }[];
  byCategory: { categoryId: string; name: string; recordings: number }[];
  byDay: { date: string; recordings: number }[];
}
