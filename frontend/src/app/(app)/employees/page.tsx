"use client";

import { useEffect, useMemo, useState } from "react";
import { Building2, Plus, Search, UserRound } from "lucide-react";
import type { ApiDepartment, ApiEmployee } from "@/types";
import { DepartmentDialog } from "@/components/employees/department-dialog";
import { EmployeeFormModal } from "@/components/employees/employee-form-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { Modal } from "@/components/ui/modal";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { describeRequestError } from "@/services/api";
import { roleLabel, useSession } from "@/services/auth";
import { listDepartments } from "@/services/departments";
import { deactivateEmployee, listEmployees } from "@/services/employees";
import { formatCallDate, listRecordingHistory } from "@/services/recordings";

/**
 * Employees page (Day 2, C8): real data from GET /api/employees and GET /api/departments.
 *
 * Only company administrators see and use it; the backend enforces the same rule on every
 * request, so this check only keeps the screen consistent. The organization always comes from
 * the signed-in session. A 401 answer ends the session and the protected layout sends the user
 * to the sign-in page.
 */

const ALL_DEPARTMENTS = "all";
const NO_DEPARTMENT = "none";

type LoadState = "loading" | "ready" | "error";

export default function EmployeesPage() {
  const session = useSession();
  const isAdmin = session?.user.roleCode === "COMPANY_ADMIN";

  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [employees, setEmployees] = useState<ApiEmployee[]>([]);
  const [departments, setDepartments] = useState<ApiDepartment[]>([]);

  const [query, setQuery] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState(ALL_DEPARTMENTS);
  const [notice, setNotice] = useState("");

  const [form, setForm] = useState<{ employee: ApiEmployee | null } | null>(null);
  const [departmentDialog, setDepartmentDialog] = useState(false);
  const [deactivating, setDeactivating] = useState<ApiEmployee | null>(null);
  const [deactivateError, setDeactivateError] = useState("");
  const [deactivateBusy, setDeactivateBusy] = useState(false);
  const [viewingEmployee, setViewingEmployee] = useState<ApiEmployee | null>(null);
  const [contributionReload, setContributionReload] = useState(0);
  const [contribution, setContribution] = useState<{
    employeeId: string;
    loading: boolean;
    error: string;
    uploadedTotal: number | null;
    latestRecordingDate: string | null;
  } | null>(null);

  useEffect(() => {
    if (!isAdmin) {
      return;
    }
    let cancelled = false;
    Promise.all([listEmployees(), listDepartments()]).then(
      ([loadedEmployees, loadedDepartments]) => {
        if (!cancelled) {
          setEmployees(loadedEmployees);
          setDepartments(loadedDepartments);
          setLoadState("ready");
        }
      },
      (failure: unknown) => {
        if (!cancelled) {
          setLoadError(describeRequestError(failure));
          setLoadState("error");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isAdmin, reloadCount]);

  useEffect(() => {
    if (!isAdmin || viewingEmployee === null) {
      return;
    }

    let cancelled = false;
    setContribution({
      employeeId: viewingEmployee.employeeId,
      loading: true,
      error: "",
      uploadedTotal: null,
      latestRecordingDate: null,
    });

    listRecordingHistory({
      page: 1,
      pageSize: 1,
      from: "",
      to: "",
      uploadStatus: "uploaded",
      search: "",
      employeeId: viewingEmployee.employeeId,
      sortBy: "uploadedAt",
      sortDirection: "desc",
    }).then(
      (result) => {
        if (!cancelled) {
          setContribution({
            employeeId: viewingEmployee.employeeId,
            loading: false,
            error: "",
            uploadedTotal: result.total,
            latestRecordingDate: result.recordings[0]?.recordingDate ?? null,
          });
        }
      },
      (failure: unknown) => {
        if (!cancelled) {
          setContribution({
            employeeId: viewingEmployee.employeeId,
            loading: false,
            error: describeRequestError(failure),
            uploadedTotal: null,
            latestRecordingDate: null,
          });
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [isAdmin, viewingEmployee, contributionReload]);

  const refresh = () => setReloadCount((count) => count + 1);

  const activeDepartments = useMemo(() => departments.filter((department) => department.status === "active"), [departments]);
  const managers = useMemo(
    () =>
      employees.filter(
        (employee) => employee.roleCode === "MANAGER" && employee.employmentStatus === "active" && employee.accountStatus === "active",
      ),
    [employees],
  );
  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return employees.filter((employee) => {
      const matchesText =
        text === "" || `${employee.fullName} ${employee.email ?? ""} ${employee.employeeCode}`.toLowerCase().includes(text);
      const matchesDepartment =
        departmentFilter === ALL_DEPARTMENTS ||
        (departmentFilter === NO_DEPARTMENT ? employee.department === null : employee.department?.departmentId === departmentFilter);
      return matchesText && matchesDepartment;
    });
  }, [employees, query, departmentFilter]);

  function handleSaved(_saved: ApiEmployee, created: boolean) {
    setForm(null);
    setNotice(created ? "The employee was added." : "The changes were saved.");
    refresh();
  }

  function handleDepartmentCreated() {
    setDepartmentDialog(false);
    setNotice("The department was added.");
    refresh();
  }

  async function confirmDeactivate() {
    if (deactivating === null || deactivateBusy) {
      return;
    }
    setDeactivateBusy(true);
    setDeactivateError("");
    try {
      await deactivateEmployee(deactivating.employeeId);
      setDeactivating(null);
      setNotice("The employee was deactivated. They can no longer sign in.");
      refresh();
    } catch (failure: unknown) {
      setDeactivateError(describeRequestError(failure));
    } finally {
      setDeactivateBusy(false);
    }
  }

  if (!isAdmin) {
    return (
      <>
        <PageTitle title="Employees" description="Manage employee profiles, departments, and managers." />
        <Card>
          <EmptyState title="Not available for your role" description="Employee management is available to company administrators." />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageTitle
        title="Employees"
        description="Manage employee profiles, departments, and managers."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setDepartmentDialog(true)} disabled={loadState !== "ready"}>
              <Building2 size={17} /> New department
            </Button>
            <Button onClick={() => setForm({ employee: null })} disabled={loadState !== "ready"}>
              <Plus size={17} /> Add employee
            </Button>
          </div>
        }
      />

      {notice && (
        <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} className="font-semibold" aria-label="Dismiss message">
            Dismiss
          </button>
        </div>
      )}

      <Card className="overflow-hidden">
        {loadState === "loading" && (
          <div className="px-5">
            <LoadingState label="Loading employees" />
          </div>
        )}

        {loadState === "error" && (
          <div className="grid gap-3 p-5">
            <ErrorState message={loadError} />
            <div>
              <Button
                variant="secondary"
                onClick={() => {
                  setLoadState("loading");
                  refresh();
                }}
              >
                Try again
              </Button>
            </div>
          </div>
        )}

        {loadState === "ready" && (
          <>
            <div className="flex flex-col gap-3 border-b border-line p-4 sm:flex-row">
              <label className="relative flex-1">
                <span className="sr-only">Search employees</span>
                <Search size={17} className="absolute left-3 top-3 text-slate-400" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search name, email, or employee code"
                  className="min-h-10 w-full rounded-lg border-line pl-9 text-sm"
                />
              </label>
              <select
                aria-label="Filter by department"
                value={departmentFilter}
                onChange={(event) => setDepartmentFilter(event.target.value)}
                className="min-h-10 rounded-lg border-line text-sm"
              >
                <option value={ALL_DEPARTMENTS}>All departments</option>
                <option value={NO_DEPARTMENT}>No department</option>
                {departments.map((department) => (
                  <option key={department.departmentId} value={department.departmentId}>
                    {department.status === "active" ? department.name : `${department.name} (inactive)`}
                  </option>
                ))}
              </select>
            </div>

            {employees.length === 0 ? (
              <EmptyState title="No employees yet" description="Add the first employee with the Add employee button." />
            ) : (
              <>
                <Table headers={["Employee", "Role", "Department", "Manager", "Status", ""]} minWidth="min-w-[860px]">
                  {visible.map((employee) => (
                    <TableRow key={employee.employeeId}>
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-3">
                          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-blue-50 text-blue-700">
                            <UserRound size={17} />
                          </span>
                          <div>
                            <p className="font-semibold text-slate-800">{employee.fullName}</p>
                            <p className="mt-0.5 text-xs text-slate-500">
                              {employee.employeeCode}
                              {employee.email ? ` · ${employee.email}` : ""}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-4 text-slate-600">{employee.roleCode ? roleLabel(employee.roleCode) : "No sign-in account"}</td>
                      <td className="px-5 py-4 text-slate-600">{employee.department?.name ?? "-"}</td>
                      <td className="px-5 py-4 text-slate-600">{employee.manager?.fullName ?? "-"}</td>
                      <td className="px-5 py-4">
                        <Badge tone={employee.employmentStatus === "active" ? "green" : "neutral"}>
                          {employee.employmentStatus === "active" ? "Active" : "Inactive"}
                        </Badge>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                          <button
                            type="button"
                            onClick={() => setViewingEmployee(employee)}
                            className="min-h-10 rounded-md px-1 font-semibold text-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                            aria-label={`View details for ${employee.fullName}`}
                          >
                            View
                          </button>
                          {employee.manageable && employee.employmentStatus === "active" ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setForm({ employee })}
                                className="min-h-10 rounded-md px-1 font-semibold text-brand-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
                                aria-label={`Edit ${employee.fullName}`}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeactivateError("");
                                  setDeactivating(employee);
                                }}
                                className="min-h-10 rounded-md px-1 font-semibold text-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
                                aria-label={`Deactivate ${employee.fullName}`}
                              >
                                Deactivate
                              </button>
                            </>
                          ) : (
                            !employee.manageable && <span className="text-xs text-slate-500">Not editable here</span>
                          )}
                        </div>
                      </td>
                    </TableRow>
                  ))}
                </Table>
                {visible.length === 0 && <p className="p-8 text-center text-sm text-slate-500">No employees match those filters.</p>}
              </>
            )}
            <div className="border-t border-line px-5 py-3 text-xs text-slate-500">
              {visible.length} of {employees.length} employees · {activeDepartments.length} active departments
            </div>
          </>
        )}
      </Card>

      {form !== null && (
        <EmployeeFormModal
          key={form.employee?.employeeId ?? "new"}
          employee={form.employee}
          departments={activeDepartments}
          managers={managers}
          onClose={() => setForm(null)}
          onSaved={handleSaved}
        />
      )}

      {departmentDialog && <DepartmentDialog onClose={() => setDepartmentDialog(false)} onCreated={handleDepartmentCreated} />}

      <Modal
        open={viewingEmployee !== null}
        title={viewingEmployee ? viewingEmployee.fullName : "Employee details"}
        description={viewingEmployee ? `Employee code ${viewingEmployee.employeeCode}` : undefined}
        onClose={() => setViewingEmployee(null)}
      >
        {viewingEmployee && (
          <div className="grid gap-5">
            <section aria-label="Employee information">
              <h3 className="text-sm font-semibold text-ink">Employee information</h3>
              <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0 rounded-lg border border-line bg-slate-50 p-3">
                  <dt className="text-xs font-medium text-slate-500">Email</dt>
                  <dd className="mt-1 break-words text-sm text-slate-800">{viewingEmployee.email ?? "Not provided"}</dd>
                </div>
                <div className="min-w-0 rounded-lg border border-line bg-slate-50 p-3">
                  <dt className="text-xs font-medium text-slate-500">Designation</dt>
                  <dd className="mt-1 break-words text-sm text-slate-800">{viewingEmployee.designation ?? "Not provided"}</dd>
                </div>
                <div className="min-w-0 rounded-lg border border-line bg-slate-50 p-3">
                  <dt className="text-xs font-medium text-slate-500">Department</dt>
                  <dd className="mt-1 break-words text-sm text-slate-800">{viewingEmployee.department?.name ?? "Not assigned"}</dd>
                </div>
                <div className="min-w-0 rounded-lg border border-line bg-slate-50 p-3">
                  <dt className="text-xs font-medium text-slate-500">Joining date</dt>
                  <dd className="mt-1 text-sm text-slate-800">
                    {viewingEmployee.joiningDate ? formatCallDate(viewingEmployee.joiningDate) : "Not provided"}
                  </dd>
                </div>
                <div className="rounded-lg border border-line bg-slate-50 p-3">
                  <dt className="text-xs font-medium text-slate-500">Employment status</dt>
                  <dd className="mt-1 text-sm capitalize text-slate-800">{viewingEmployee.employmentStatus}</dd>
                </div>
                <div className="rounded-lg border border-line bg-slate-50 p-3">
                  <dt className="text-xs font-medium text-slate-500">Role</dt>
                  <dd className="mt-1 text-sm text-slate-800">
                    {viewingEmployee.roleCode ? roleLabel(viewingEmployee.roleCode) : "No sign-in account"}
                  </dd>
                </div>
              </dl>
            </section>

            <section aria-label="Recording contributions">
              <h3 className="text-sm font-semibold text-ink">Recording contributions</h3>
              {contribution?.employeeId !== viewingEmployee.employeeId || contribution.loading ? (
                <LoadingState label="Loading recording contributions" />
              ) : contribution.error ? (
                <div className="mt-3">
                  <ErrorState message={contribution.error} onRetry={() => setContributionReload((count) => count + 1)} />
                </div>
              ) : (
                <>
                  <dl className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border border-line bg-slate-50 p-3">
                      <dt className="text-xs font-medium text-slate-500">Uploaded recordings (all time)</dt>
                      <dd className="mt-1 text-lg font-semibold text-ink">
                        {contribution.uploadedTotal === null ? "Unavailable" : contribution.uploadedTotal.toLocaleString()}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-line bg-slate-50 p-3">
                      <dt className="text-xs font-medium text-slate-500">Call date on most recent upload</dt>
                      <dd className="mt-1 text-sm text-slate-800">
                        {contribution.latestRecordingDate ? formatCallDate(contribution.latestRecordingDate) : "No uploads yet"}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-xs leading-5 text-slate-500">
                    Upload totals for today, this week, and this month are unavailable from the current API.
                  </p>
                </>
              )}
            </section>
            <div className="flex justify-end border-t border-line pt-4">
              <Button variant="secondary" onClick={() => setViewingEmployee(null)}>
                Back to employee list
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deactivating !== null}
        title="Deactivate employee?"
        description={
          deactivating
            ? `${deactivating.fullName} will no longer be able to sign in. Their records are kept; this cannot be undone from this page.`
            : undefined
        }
        onClose={() => (deactivateBusy ? undefined : setDeactivating(null))}
      >
        <div className="grid gap-4">
          {deactivateError && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              {deactivateError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDeactivating(null)} disabled={deactivateBusy}>
              Cancel
            </Button>
            <Button type="button" variant="danger" onClick={confirmDeactivate} loading={deactivateBusy}>
              Deactivate
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
