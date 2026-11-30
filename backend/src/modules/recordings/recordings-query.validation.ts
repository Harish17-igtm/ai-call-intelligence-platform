/**
 * Strict validation of the recording history query string and of recording ids (Day 4, C13/C14).
 *
 * Everything is refused (the caller answers 400) unless it is exactly valid:
 * - unknown parameters, and parameters sent more than once (arrays), and empty values;
 * - page: a whole number 1..100000; pageSize: a whole number 1..100 (default 20). No sign, no
 *   fraction, no leading zero, no exponent;
 * - categoryId, productServiceId, recordingId: positive whole numbers of at most 18 digits without
 *   a leading zero; employeeId: a UUID, lower-cased;
 * - from, to: real calendar dates YYYY-MM-DD, not before 2000-01-01 and not after today in India
 *   (Asia/Kolkata); from must not be later than to;
 * - uploadStatus: uploading, uploaded or failed;
 * - search: a trimmed two-to-100-character literal substring (well-formed text, no control
 *   characters; '%' and '_' are ordinary characters, never wildcards);
 * - sortBy/sortDirection: one supported field and one asc/desc direction, supplied together.
 * Filters can only NARROW what the caller's role may see; they never widen it.
 */
import { normalizeEmployeeId } from '../../common/tenant-identifiers.js';
import {
  EARLIEST_RECORDING_DATE,
  RECORDING_TIME_ZONE,
  calendarDateIn,
} from './recordings.validation.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE = 100_000;
export const MAX_HISTORY_SEARCH_LENGTH = 100;
export const MIN_HISTORY_SEARCH_LENGTH = 2;

const POSITIVE_ID = /^[1-9][0-9]{0,17}$/;
const PAGE_NUMBER = /^[1-9][0-9]{0,5}$/;
const PAGE_SIZE_NUMBER = /^[1-9][0-9]{0,2}$/;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const HISTORY_SORT_FIELDS = ['uploadedAt', 'filename'] as const;
const SORT_DIRECTIONS = ['asc', 'desc'] as const;

export const UPLOAD_STATUS_FILTERS = ['uploading', 'uploaded', 'failed'] as const;
export type UploadStatusFilter = (typeof UPLOAD_STATUS_FILTERS)[number];
export type HistorySortField = (typeof HISTORY_SORT_FIELDS)[number];
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

const ALLOWED_PARAMETERS: ReadonlySet<string> = new Set([
  'page',
  'pageSize',
  'from',
  'to',
  'categoryId',
  'productServiceId',
  'employeeId',
  'uploadStatus',
  'search',
  'sortBy',
  'sortDirection',
]);

export interface HistoryQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly from: string | null;
  readonly to: string | null;
  readonly categoryId: string | null;
  readonly productServiceId: string | null;
  readonly employeeId: string | null;
  readonly uploadStatus: UploadStatusFilter | null;
  readonly search: string | null;
  readonly sortBy: HistorySortField | null;
  readonly sortDirection: SortDirection | null;
}

export type HistoryQueryCheck = { readonly ok: true; readonly value: HistoryQuery } | { readonly ok: false };
export type EmployeeOptionsQueryCheck = { readonly ok: true; readonly value: string } | { readonly ok: false };

/** Control characters (C0, DEL, C1), including NUL, which PostgreSQL cannot store in a text parameter. */
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

function parseSearchText(value: string): string | null {
  const search = value.trim();
  if (
    search.length < MIN_HISTORY_SEARCH_LENGTH ||
    search.length > MAX_HISTORY_SEARCH_LENGTH ||
    !search.isWellFormed() ||
    CONTROL_CHARACTER.test(search)
  ) {
    return null;
  }
  return search;
}

const isHistorySortField = (value: string): value is HistorySortField =>
  (HISTORY_SORT_FIELDS as readonly string[]).includes(value);
const isSortDirection = (value: string): value is SortDirection =>
  (SORT_DIRECTIONS as readonly string[]).includes(value);

/** True for a positive whole number of at most 18 digits, written without a leading zero. */
export function isRecordingId(value: unknown): value is string {
  return typeof value === 'string' && POSITIVE_ID.test(value);
}

const isCalendarDate = (value: string): boolean => {
  if (!ISO_DATE.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const isUploadStatus = (value: string): value is UploadStatusFilter =>
  (UPLOAD_STATUS_FILTERS as readonly string[]).includes(value);

/** Validates req.query. `now` is only used for "not after today in India". */
export function parseHistoryQuery(query: unknown, now: Date): HistoryQueryCheck {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    return { ok: false };
  }
  const raw = new Map<string, string>();
  for (const name of Object.keys(query)) {
    const value = (query as Record<string, unknown>)[name];
    // Unknown names, repeated parameters (arrays) and nested values are refused.
    if (!ALLOWED_PARAMETERS.has(name) || typeof value !== 'string') {
      return { ok: false };
    }
    raw.set(name, value);
  }

  let page = 1;
  const pageText = raw.get('page');
  if (pageText !== undefined) {
    if (!PAGE_NUMBER.test(pageText) || Number(pageText) > MAX_PAGE) {
      return { ok: false };
    }
    page = Number(pageText);
  }
  let pageSize = DEFAULT_PAGE_SIZE;
  const pageSizeText = raw.get('pageSize');
  if (pageSizeText !== undefined) {
    if (!PAGE_SIZE_NUMBER.test(pageSizeText) || Number(pageSizeText) > MAX_PAGE_SIZE) {
      return { ok: false };
    }
    pageSize = Number(pageSizeText);
  }

  const today = calendarDateIn(RECORDING_TIME_ZONE, now);
  const dates: Record<'from' | 'to', string | null> = { from: null, to: null };
  for (const name of ['from', 'to'] as const) {
    const text = raw.get(name);
    if (text === undefined) {
      continue;
    }
    if (!isCalendarDate(text) || text < EARLIEST_RECORDING_DATE || text > today) {
      return { ok: false };
    }
    dates[name] = text;
  }
  if (dates.from !== null && dates.to !== null && dates.from > dates.to) {
    return { ok: false };
  }

  const ids: Record<'categoryId' | 'productServiceId' | 'employeeId', string | null> = {
    categoryId: null,
    productServiceId: null,
    employeeId: null,
  };
  for (const name of ['categoryId', 'productServiceId', 'employeeId'] as const) {
    const text = raw.get(name);
    if (text === undefined) {
      continue;
    }
    // employeeId is a UUID (migration 017); the other two stay positive whole numbers.
    if (name === 'employeeId') {
      const employeeId = normalizeEmployeeId(text);
      if (employeeId === null) {
        return { ok: false };
      }
      ids[name] = employeeId;
      continue;
    }
    if (!isRecordingId(text)) {
      return { ok: false };
    }
    ids[name] = text;
  }

  let uploadStatus: UploadStatusFilter | null = null;
  const statusText = raw.get('uploadStatus');
  if (statusText !== undefined) {
    if (!isUploadStatus(statusText)) {
      return { ok: false };
    }
    uploadStatus = statusText;
  }

  let search: string | null = null;
  const searchText = raw.get('search');
  if (searchText !== undefined) {
    search = parseSearchText(searchText);
    if (search === null) {
      return { ok: false };
    }
  }

  const sortByText = raw.get('sortBy');
  const sortDirectionText = raw.get('sortDirection');
  if ((sortByText === undefined) !== (sortDirectionText === undefined)) {
    return { ok: false };
  }
  let sortBy: HistorySortField | null = null;
  let sortDirection: SortDirection | null = null;
  if (sortByText !== undefined && sortDirectionText !== undefined) {
    if (!isHistorySortField(sortByText) || !isSortDirection(sortDirectionText)) {
      return { ok: false };
    }
    sortBy = sortByText;
    sortDirection = sortDirectionText;
  }

  return {
    ok: true,
    value: { page, pageSize, from: dates.from, to: dates.to, ...ids, uploadStatus, search, sortBy, sortDirection },
  };
}

/** Validates the search term for GET /api/recordings/employee-options. */
export function parseEmployeeOptionsQuery(query: unknown): EmployeeOptionsQueryCheck {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    return { ok: false };
  }
  const values = query as Record<string, unknown>;
  if (Object.keys(values).length !== 1 || typeof values['search'] !== 'string') {
    return { ok: false };
  }
  const search = parseSearchText(values['search']);
  return search === null ? { ok: false } : { ok: true, value: search };
}

/** The dashboard takes no parameters at all. */
export function hasNoQueryParameters(query: unknown): boolean {
  return typeof query === 'object' && query !== null && !Array.isArray(query) && Object.keys(query).length === 0;
}
