import type { Employee, Organization, Recording } from "@/types";

export const organizations: Organization[] = [
  { id: "ORG-001", name: "Durozen Technologies", code: "DUROZEN", employees: 42, status: "Active", createdAt: "21 Nov 2026" },
  { id: "ORG-002", name: "Northstar Sales Group", code: "NORTHSTAR", employees: 28, status: "Active", createdAt: "18 Nov 2026" },
  { id: "ORG-003", name: "Riverline Services", code: "RIVERLINE", employees: 16, status: "Inactive", createdAt: "02 Nov 2026" },
  { id: "ORG-004", name: "Brightpath Connect", code: "BRIGHTPATH", employees: 31, status: "Active", createdAt: "28 Oct 2026" },
];

export const employees: Employee[] = [
  { id: "EMP-1042", name: "Ananya Raman", email: "ananya.r@durozen.example", department: "Inside Sales", manager: "Karthik S.", status: "Active" },
  { id: "EMP-1038", name: "Vikram Nair", email: "vikram.n@durozen.example", department: "Customer Growth", manager: "Priya M.", status: "Active" },
  { id: "EMP-1021", name: "Meera Krishnan", email: "meera.k@durozen.example", department: "Inside Sales", manager: "Karthik S.", status: "Active" },
  { id: "EMP-0994", name: "Arjun Das", email: "arjun.d@durozen.example", department: "Renewals", manager: "Priya M.", status: "Inactive" },
  { id: "EMP-0982", name: "Divya Suresh", email: "divya.s@durozen.example", department: "Customer Growth", manager: "Priya M.", status: "Active" },
];

export const recordings: Recording[] = [
  { id: "REC-24018", customer: "Customer ref. C-418", employee: "Ananya Raman", date: "22 Nov 2026, 10:42 AM", duration: "08:34", fileStatus: "Ready", processing: "Completed", category: "Product inquiry" },
  { id: "REC-24017", customer: "Customer ref. C-407", employee: "Vikram Nair", date: "22 Nov 2026, 10:16 AM", duration: "12:08", fileStatus: "Ready", processing: "Transcribing", category: "Follow-up" },
  { id: "REC-24016", customer: "Customer ref. C-391", employee: "Meera Krishnan", date: "22 Nov 2026, 09:54 AM", duration: "06:21", fileStatus: "Ready", processing: "Queued", category: "New lead" },
  { id: "REC-24015", customer: "Customer ref. C-382", employee: "Divya Suresh", date: "21 Nov 2026, 04:31 PM", duration: "09:47", fileStatus: "Failed", processing: "Failed", category: "Renewal" },
  { id: "REC-24014", customer: "Customer ref. C-376", employee: "Ananya Raman", date: "21 Nov 2026, 04:02 PM", duration: "07:16", fileStatus: "Ready", processing: "Uploaded", category: "Product inquiry" },
  { id: "REC-24013", customer: "Customer ref. C-369", employee: "Meera Krishnan", date: "21 Nov 2026, 03:48 PM", duration: "10:05", fileStatus: "Validating", processing: "Validating", category: "New lead" },
  { id: "REC-24012", customer: "Customer ref. C-358", employee: "Vikram Nair", date: "21 Nov 2026, 03:17 PM", duration: "05:51", fileStatus: "Ready", processing: "Analysing", category: "Follow-up" },
];
