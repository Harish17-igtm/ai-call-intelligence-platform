"use client";

/**
 * Recording history (Day 4, C16; Day 5, D5-02 -> backend GET /api/recordings and /employee-options).
 *
 * The server decides what each role sees: an employee's own uploads, a manager's direct reports, or
 * the whole organization. Every control here only NARROWS that view and is repeated by the server;
 * nothing on this page is a security boundary. An employee gets no employee filter at all, and the
 * page never sends an employee id for them.
 *
 * Controls: search (file name, employee, customer reference; literal text), employee filter
 * (typeahead, managers and admins), date range, upload status, sort (upload time or file name, with
 * a direction; the default is call date, newest first), page size and previous/next. States: loading,
 * empty, no matches, error with "Try again". Below 768 px the table becomes a list of cards.
 * Real data only: no mock fallback.
 */
import Link from "next/link";
import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { Search, X } from "lucide-react";
import type { ApiRecordingPage, ApiRecordingRow, RecordingEmployeeOption, RecordingFilters } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { Table, TableRow } from "@/components/ui/table";
import { describeRequestError } from "@/services/api";
import { useSession } from "@/services/auth";
import { formatCallDate, formatFileSize, listRecordingEmployeeOptions, listRecordingHistory } from "@/services/recordings";

const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 20;
const MIN_SEARCH_LENGTH = 2;
const MAX_SEARCH_LENGTH = 100;
const TYPING_DELAY_MS = 300;
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

const STATUS_BADGES = {
  uploaded: { label: "Uploaded", tone: "green" },
  uploading: { label: "Uploading", tone: "amber" },
  failed: { label: "Failed", tone: "red" },
} as const;

/** Only the sort fields the server supports. The default (empty) is call date, newest first. */
const SORT_CHOICES = [
  { value: "", label: "Call date, newest first (default)" },
  { value: "uploadedAt:desc", label: "Upload time, newest first" },
  { value: "uploadedAt:asc", label: "Upload time, oldest first" },
  { value: "filename:asc", label: "File name, A to Z" },
  { value: "filename:desc", label: "File name, Z to A" },
] as const;

const pad = (value: number) => String(value).padStart(2, "0");
function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const INITIAL_FILTERS: RecordingFilters = {
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  from: "",
  to: "",
  uploadStatus: "",
  search: "",
  employeeId: "",
  sortBy: "",
  sortDirection: "desc",
};

const fieldClass =
  "min-h-11 w-full rounded-lg border border-line bg-white px-3.5 text-sm text-ink placeholder:text-slate-500 focus:border-brand-600 focus:ring-brand-600";

export default function RecordingsPage() {
  const session = useSession();
  const roleCode = session?.user.roleCode ?? "";
  const isEmployee = roleCode === "EMPLOYEE";
  const canFilterByEmployee = roleCode === "MANAGER" || roleCode === "COMPANY_ADMIN";

  const [filters, setFilters] = useState<RecordingFilters>(INITIAL_FILTERS);
  const [searchInput, setSearchInput] = useState("");
  const [result, setResult] = useState<ApiRecordingPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const [selectedEmployee, setSelectedEmployee] = useState<RecordingEmployeeOption | null>(null);
  const [employeeInput, setEmployeeInput] = useState("");
  const [options, setOptions] = useState<RecordingEmployeeOption[]>([]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [optionsMessage, setOptionsMessage] = useState("");
  const [activeOption, setActiveOption] = useState(-1);
  const listId = useId();

  const searchText = searchInput.trim();
  const searchProblem =
    searchText.length > 0 && CONTROL_CHARACTER.test(searchText)
      ? "The search contains characters that are not allowed."
      : searchText.length > 0 && searchText.length < MIN_SEARCH_LENGTH
        ? `Type at least ${MIN_SEARCH_LENGTH} characters to search.`
        : "";
  const dateOrderProblem = filters.from !== "" && filters.to !== "" && filters.from > filters.to;
  const hasFilters =
    filters.search !== "" || filters.employeeId !== "" || filters.from !== "" || filters.to !== "" || filters.uploadStatus !== "";

  // Apply the typed search shortly after typing stops, and only when it is valid.
  useEffect(() => {
    const applied = searchProblem === "" ? searchText : "";
    const timer = window.setTimeout(() => {
      setFilters((current) => (current.search === applied ? current : { ...current, page: 1, search: applied }));
    }, TYPING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [searchText, searchProblem]);

  // Offer matching employees while the user types (managers and admins only).
  useEffect(() => {
    if (!canFilterByEmployee || selectedEmployee !== null) {
      return;
    }
    const text = employeeInput.trim();
    if (text.length < MIN_SEARCH_LENGTH || CONTROL_CHARACTER.test(text)) {
      setOptions([]);
      setOptionsMessage("");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      listRecordingEmployeeOptions(text)
        .then((found) => {
          if (cancelled) return;
          setOptions(found);
          setActiveOption(-1);
          setOptionsMessage(found.length === 0 ? "No employees match." : `${found.length} employee${found.length === 1 ? "" : "s"} found.`);
        })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setOptions([]);
          setOptionsMessage(describeRequestError(reason));
        });
    }, TYPING_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [employeeInput, canFilterByEmployee, selectedEmployee]);

  // Load the history whenever an applied filter changes or "Try again" is pressed.
  useEffect(() => {
    if (dateOrderProblem) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    listRecordingHistory(filters)
      .then((page) => {
        if (!cancelled) setResult(page);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setResult(null);
          setError(describeRequestError(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filters, reloadKey, dateOrderProblem]);

  function change(next: Partial<RecordingFilters>) {
    setFilters((current) => ({ ...current, page: 1, ...next }));
  }

  function chooseEmployee(option: RecordingEmployeeOption) {
    setSelectedEmployee(option);
    setOptionsOpen(false);
    setOptions([]);
    setOptionsMessage("");
    setEmployeeInput("");
    change({ employeeId: option.employeeId });
  }

  function clearEmployee() {
    setSelectedEmployee(null);
    setEmployeeInput("");
    change({ employeeId: "" });
  }

  function onEmployeeKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && options.length > 0) {
      event.preventDefault();
      setOptionsOpen(true);
      setActiveOption((index) => (index + 1) % options.length);
    } else if (event.key === "ArrowUp" && options.length > 0) {
      event.preventDefault();
      setOptionsOpen(true);
      setActiveOption((index) => (index <= 0 ? options.length - 1 : index - 1));
    } else if (event.key === "Enter" && optionsOpen && activeOption >= 0) {
      event.preventDefault();
      const option = options[activeOption];
      if (option !== undefined) chooseEmployee(option);
    } else if (event.key === "Escape") {
      setOptionsOpen(false);
      setActiveOption(-1);
    }
  }

  function clearFilters() {
    setSearchInput("");
    setSelectedEmployee(null);
    setEmployeeInput("");
    setOptions([]);
    setOptionsMessage("");
    setFilters((current) => ({ ...INITIAL_FILTERS, pageSize: current.pageSize }));
  }

  const sortValue = filters.sortBy === "" ? "" : `${filters.sortBy}:${filters.sortDirection}`;
  const totalPages = result === null ? 1 : Math.max(1, Math.ceil(result.total / result.pageSize));
  const firstShown = result === null || result.recordings.length === 0 ? 0 : (result.page - 1) * result.pageSize + 1;
  const lastShown = result === null || result.recordings.length === 0 ? 0 : firstShown + result.recordings.length - 1;
  const description = isEmployee
    ? "Your uploaded call recordings."
    : roleCode === "MANAGER"
      ? "Call recordings uploaded by your team."
      : "Call recordings uploaded across your organization.";
  const headers = ["File", ...(isEmployee ? [] : ["Employee"]), "Call date", "Category", "Product or service", "Upload", "Analysis", "Size", ""];

  const resultSummary = loading
    ? "Loading recordings."
    : error !== "" || result === null
      ? ""
      : result.total === 0
        ? "No recordings found."
        : `${result.total} recording${result.total === 1 ? "" : "s"} found. Showing ${firstShown} to ${lastShown}.`;

  return (
    <>
      <PageTitle
        title="Recordings"
        description={description}
      />
      <Card className="mb-5 overflow-visible">
        <div className="border-b border-line px-4 py-4">
          <h2 className="font-semibold text-ink">Filters</h2>
        </div>
        <form className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => event.preventDefault()} role="search" aria-label="Filter recordings">
          <div className="grid gap-1.5 sm:col-span-2">
            <label htmlFor="history-search" className="text-sm font-medium text-slate-700">
              Search
            </label>
            <div className="relative">
              <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                id="history-search"
                type="search"
                value={searchInput}
                maxLength={MAX_SEARCH_LENGTH}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder={isEmployee ? "File name or customer reference" : "File name, employee or customer reference"}
                aria-invalid={searchProblem !== ""}
                aria-describedby={searchProblem !== "" ? "history-search-hint" : undefined}
                className={`${fieldClass} pl-10`}
              />
            </div>
            {searchProblem !== "" && (
              <p id="history-search-hint" role="status" className="text-sm text-slate-600">
                {searchProblem}
              </p>
            )}
          </div>

          {canFilterByEmployee && (
            <div className="grid gap-1.5 sm:col-span-2">
              <label htmlFor="history-employee" className="text-sm font-medium text-slate-700">
                Employee
              </label>
              {selectedEmployee !== null ? (
                <div className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-line bg-slate-50 px-3.5 text-sm text-ink">
                  <span className="min-w-0 truncate">
                    {selectedEmployee.fullName} <span className="text-slate-500">({selectedEmployee.employeeCode})</span>
                  </span>
                  <button
                    type="button"
                    onClick={clearEmployee}
                    aria-label={`Remove the employee filter: ${selectedEmployee.fullName}`}
                    className="rounded p-1.5 text-slate-500 hover:bg-slate-200"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <input
                    id="history-employee"
                    type="text"
                    role="combobox"
                    aria-expanded={optionsOpen && options.length > 0}
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeOption >= 0 ? `${listId}-option-${activeOption}` : undefined}
                    autoComplete="off"
                    maxLength={MAX_SEARCH_LENGTH}
                    value={employeeInput}
                    onChange={(event) => {
                      setEmployeeInput(event.target.value);
                      setOptionsOpen(true);
                    }}
                    onFocus={() => setOptionsOpen(true)}
                    onBlur={() => setOptionsOpen(false)}
                    onKeyDown={onEmployeeKeyDown}
                    placeholder="Type a name or employee code"
                    className={fieldClass}
                  />
                  {optionsOpen && options.length > 0 && (
                    <ul id={listId} role="listbox" aria-label="Matching employees" className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-line bg-white py-1 shadow-lg">
                      {options.map((option, index) => (
                        <li
                          key={option.employeeId}
                          id={`${listId}-option-${index}`}
                          role="option"
                          aria-selected={index === activeOption}
                          // mouseDown (not click) so the input keeps focus and the list does not close first.
                          onMouseDown={(event) => {
                            event.preventDefault();
                            chooseEmployee(option);
                          }}
                          className={`cursor-pointer px-3.5 py-2 text-sm ${index === activeOption ? "bg-brand-50 text-brand-700" : "text-ink hover:bg-slate-50"}`}
                        >
                          {option.fullName} <span className="text-slate-500">({option.employeeCode})</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <p role="status" className="sr-only">
                {selectedEmployee === null ? optionsMessage : ""}
              </p>
              {selectedEmployee === null && optionsMessage !== "" && options.length === 0 && <p className="text-sm text-slate-600">{optionsMessage}</p>}
            </div>
          )}

          <div className="grid gap-1.5">
            <label htmlFor="history-from" className="text-sm font-medium text-slate-700">
              From
            </label>
            <input id="history-from" type="date" value={filters.from} max={todayLocal()} onChange={(event) => change({ from: event.target.value })} className={fieldClass} />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="history-to" className="text-sm font-medium text-slate-700">
              To
            </label>
            <input id="history-to" type="date" value={filters.to} max={todayLocal()} onChange={(event) => change({ to: event.target.value })} className={fieldClass} />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="history-status" className="text-sm font-medium text-slate-700">
              Upload status
            </label>
            <select
              id="history-status"
              value={filters.uploadStatus}
              onChange={(event) => change({ uploadStatus: event.target.value as RecordingFilters["uploadStatus"] })}
              className={fieldClass}
            >
              <option value="">All statuses</option>
              <option value="uploaded">Uploaded</option>
              <option value="uploading">Uploading</option>
              <option value="failed">Failed</option>
            </select>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="history-sort" className="text-sm font-medium text-slate-700">
              Sort by
            </label>
            <select
              id="history-sort"
              value={sortValue}
              onChange={(event) => {
                const [sortBy, sortDirection] = event.target.value.split(":");
                change(
                  sortBy === "uploadedAt" || sortBy === "filename"
                    ? { sortBy, sortDirection: sortDirection === "asc" ? "asc" : "desc" }
                    : { sortBy: "", sortDirection: "desc" },
                );
              }}
              className={fieldClass}
            >
              {SORT_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="history-page-size" className="text-sm font-medium text-slate-700">
              Per page
            </label>
            <select id="history-page-size" value={filters.pageSize} onChange={(event) => change({ pageSize: Number(event.target.value) })} className={fieldClass}>
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end sm:col-span-2 lg:col-span-1">
            <Button type="button" variant="secondary" className="w-full" onClick={clearFilters} disabled={!hasFilters && searchInput === "" && filters.sortBy === ""}>
              Clear filters
            </Button>
          </div>
        </form>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-line px-5 py-4">
          <h2 className="font-semibold text-ink">Recording results</h2>
        </div>
        <p role="status" className="sr-only">
          {resultSummary}
        </p>
        <div aria-busy={loading}>
          {dateOrderProblem && (
            <div className="p-4">
              <ErrorState message="The From date cannot be later than the To date." />
            </div>
          )}
          {!dateOrderProblem && loading && (
            <div className="px-5">
              <LoadingState label="Loading recordings" />
            </div>
          )}
          {!dateOrderProblem && !loading && error !== "" && (
            <div className="p-4">
              <ErrorState message={error} onRetry={() => setReloadKey((key) => key + 1)} />
            </div>
          )}
          {!dateOrderProblem && !loading && error === "" && result !== null && result.recordings.length === 0 && (
            <div>
              <EmptyState
                title={result.total > 0 ? "No recordings on this page" : hasFilters ? "No recordings match" : "No recordings yet"}
                description={
                  result.total > 0
                    ? "This page is past the last result."
                    : hasFilters
                      ? "No recordings match these filters. Try fewer or different filters."
                      : isEmployee
                        ? "Recordings you upload will appear here."
                        : "Recordings will appear here once they are uploaded."
                }
              />
              {(hasFilters || result.total > 0) && (
                <div className="flex justify-center pb-8">
                  <Button type="button" variant="secondary" onClick={result.total > 0 ? () => change({}) : clearFilters}>
                    {result.total > 0 ? "Go to the first page" : "Clear filters"}
                  </Button>
                </div>
              )}
            </div>
          )}
          {!dateOrderProblem && !loading && error === "" && result !== null && result.recordings.length > 0 && (
            <>
              <ul className="divide-y divide-line md:hidden" aria-label="Recordings">
                {result.recordings.map((recording) => (
                  <RecordingCard key={recording.recordingId} recording={recording} showEmployee={!isEmployee} />
                ))}
              </ul>
              <div className="hidden md:block">
                <Table headers={headers} minWidth="min-w-[860px]" caption="Recordings">
                  {result.recordings.map((recording) => {
                    const badge = STATUS_BADGES[recording.uploadStatus];
                    return (
                      <TableRow key={recording.recordingId}>
                        <td className="max-w-56 truncate px-5 py-4 font-medium text-ink">
                          {recording.originalFilename}
                          {recording.customerReference && <span className="block truncate text-xs font-normal text-slate-500">Ref. {recording.customerReference}</span>}
                        </td>
                        {!isEmployee && (
                          <td className="px-5 py-4 text-slate-600">
                            {recording.employee.fullName}
                            <span className="block text-xs text-slate-500">{recording.employee.employeeCode}</span>
                          </td>
                        )}
                        <td className="px-5 py-4 text-slate-600">{formatCallDate(recording.recordingDate)}</td>
                        <td className="px-5 py-4 text-slate-600">{recording.categoryName}</td>
                        <td className="px-5 py-4 text-slate-600">{recording.productServiceName}</td>
                        <td className="px-5 py-4">
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </td>
                        <td className="px-5 py-4">
                          <Badge>Pending</Badge>
                        </td>
                        <td className="px-5 py-4 text-slate-600">{formatFileSize(recording.fileSizeBytes)}</td>
                        <td className="px-5 py-4 text-right">
                          <Link href={`/recordings/${recording.recordingId}`} className="text-sm font-semibold text-brand-700" aria-label={`View ${recording.originalFilename}`}>
                            View
                          </Link>
                        </td>
                      </TableRow>
                    );
                  })}
                </Table>
              </div>
              <nav aria-label="Recording pages" className="flex flex-col items-start justify-between gap-3 border-t border-line px-5 py-3 text-sm text-slate-600 sm:flex-row sm:items-center">
                <span>
                  Showing {firstShown}–{lastShown} of {result.total} · page {result.page} of {totalPages}
                </span>
                <div className="flex gap-2">
                  <Button type="button" variant="secondary" disabled={filters.page <= 1} onClick={() => setFilters((current) => ({ ...current, page: current.page - 1 }))}>
                    Previous
                  </Button>
                  <Button type="button" variant="secondary" disabled={filters.page >= totalPages} onClick={() => setFilters((current) => ({ ...current, page: current.page + 1 }))}>
                    Next
                  </Button>
                </div>
              </nav>
            </>
          )}
        </div>
      </Card>
    </>
  );
}

/** One recording as a card, for narrow screens. */
function RecordingCard({ recording, showEmployee }: { recording: ApiRecordingRow; showEmployee: boolean }) {
  const badge = STATUS_BADGES[recording.uploadStatus];
  return (
    <li>
      <Link href={`/recordings/${recording.recordingId}`} className="block px-4 py-4 hover:bg-slate-50/70">
        <div className="flex items-start justify-between gap-3">
          <span className="min-w-0 break-words font-semibold text-ink">{recording.originalFilename}</span>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {showEmployee && (
            <>
              <dt className="text-slate-500">Employee</dt>
              <dd className="text-slate-700">
                {recording.employee.fullName} ({recording.employee.employeeCode})
              </dd>
            </>
          )}
          <dt className="text-slate-500">Call date</dt>
          <dd className="text-slate-700">{formatCallDate(recording.recordingDate)}</dd>
          <dt className="text-slate-500">Category</dt>
          <dd className="text-slate-700">{recording.categoryName}</dd>
          <dt className="text-slate-500">Product</dt>
          <dd className="text-slate-700">{recording.productServiceName}</dd>
          <dt className="text-slate-500">Size</dt>
          <dd className="text-slate-700">{formatFileSize(recording.fileSizeBytes)}</dd>
          <dt className="text-slate-500">Analysis</dt>
          <dd>
            <Badge>Pending</Badge>
          </dd>
        </dl>
      </Link>
    </li>
  );
}
