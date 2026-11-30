import type { Employee, Organization } from "@/types";

export const organizations: Organization[] = [
  { id: "ORG-001", name: "Demo Organization", code: "DEMO", employees: 42, status: "Active", createdAt: "21 Nov 2026" },
  { id: "ORG-002", name: "Northstar Sales Group", code: "NORTHSTAR", employees: 28, status: "Active", createdAt: "18 Nov 2026" },
  { id: "ORG-003", name: "Riverline Services", code: "RIVERLINE", employees: 16, status: "Inactive", createdAt: "02 Nov 2026" },
  { id: "ORG-004", name: "Brightpath Connect", code: "BRIGHTPATH", employees: 31, status: "Active", createdAt: "28 Oct 2026" },
];

export const employees: Employee[] = [
  { id: "EMP-1042", name: "Ananya Raman", email: "ananya.r@demo.example", department: "Inside Sales", manager: "Karthik S.", status: "Active" },
  { id: "EMP-1038", name: "Vikram Nair", email: "vikram.n@demo.example", department: "Customer Growth", manager: "Priya M.", status: "Active" },
  { id: "EMP-1021", name: "Meera Krishnan", email: "meera.k@demo.example", department: "Inside Sales", manager: "Karthik S.", status: "Active" },
  { id: "EMP-0994", name: "Arjun Das", email: "arjun.d@demo.example", department: "Renewals", manager: "Priya M.", status: "Inactive" },
  { id: "EMP-0982", name: "Divya Suresh", email: "divya.s@demo.example", department: "Customer Growth", manager: "Priya M.", status: "Active" },
];
