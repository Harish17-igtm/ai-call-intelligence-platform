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
