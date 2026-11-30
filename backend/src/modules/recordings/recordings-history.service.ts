/**
 * Recording history and detail (Day 4, C13/C14): the recordings a signed-in user may see.
 *
 * Visibility comes from ONE shared rule (recordings-scope.ts): employee = own uploads, manager =
 * direct reports' recordings, company admin = the whole organization. Every query runs in
 * withTenantTransaction with the authenticated tenant context, so Row-Level Security applies as
 * well, and every query repeats the organization condition. The organization and the user come only
 * from that context, never from the request. Soft-deleted recordings are never returned.
 *
 * All values are bound parameters; the only SQL built at run time is a list of fixed condition
 * texts. Rows are validated before they are returned; an unexpected shape fails closed. Nothing
 * returned names the bucket, the object key or any credential.
 */
import { isValidEmployeeId } from '../../common/tenant-identifiers.js';
import { type AuthenticatedTenantContext, withTenantTransaction } from '../../database/connection.js';
import type { TenantRoleCode } from '../../middleware/authorization.middleware.js';
import { UnexpectedRecordingRowError } from './recordings.service.js';
import type { HistoryQuery, HistorySortField, SortDirection } from './recordings-query.validation.js';
import { visibilitySql } from './recordings-scope.js';

export type UploadStatus = 'uploading' | 'uploaded' | 'failed';

export interface RecordingRow {
  readonly recordingId: string;
  readonly employee: { readonly employeeId: string; readonly employeeCode: string; readonly fullName: string };
  readonly originalFilename: string;
  /** YYYY-MM-DD */
  readonly recordingDate: string;
  readonly categoryName: string;
  readonly productServiceName: string;
  readonly customerReference: string | null;
  readonly callOutcome: string | null;
  readonly uploadStatus: UploadStatus;
  readonly recordingStatus: string | null;
  /** AI analysis is not part of Day 4: always "pending". */
  readonly analysisStatus: 'pending';
  readonly fileSizeBytes: number | null;
  readonly uploadedAt: string | null;
  readonly createdAt: string;
}

export interface RecordingDetail extends RecordingRow {
  readonly description: string | null;
  readonly consentVersion: string;
  readonly consentDeclaredAt: string;
  readonly contentType: string;
  /** Not extracted yet (audio analysis is out of scope), so always null. */
  readonly durationSeconds: number | null;
  readonly canPlay: boolean;
}

export interface RecordingPage {
  readonly recordings: RecordingRow[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface RecordingEmployeeOption {
  readonly employeeId: string;
  readonly employeeCode: string;
  readonly fullName: string;
}

export const EMPLOYEE_OPTIONS_LIMIT = 50;

const ROW_COLUMNS =
  'r.recording_id, r.original_filename, ' +
  "to_char(r.recording_date, 'YYYY-MM-DD') AS recording_date, " +
  'r.customer_reference, r.call_outcome, r.upload_status, r.recording_status, ' +
  'r.file_size_bytes, r.uploaded_at, r.created_at, ' +
  'e.employee_id, e.employee_code, e.full_name, c.category_name, p.product_service_name';

const ROW_JOINS =
  'FROM public.call_recordings r ' +
  'JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id ' +
  'JOIN public.call_categories c ON c.category_id = r.category_id AND c.organization_id = r.organization_id ' +
  'JOIN public.product_services p ON p.product_service_id = r.product_service_id AND p.organization_id = r.organization_id ';

const BASE_CONDITIONS = 'r.organization_id = $1 AND r.deleted_at IS NULL';

export const DETAIL_EXTRA_COLUMNS = ', r.description, r.consent_version, r.consent_declared_at, r.mime_type';

function sortDirectionSql(direction: SortDirection | null): 'ASC' | 'DESC' {
  if (direction === 'asc') {
    return 'ASC';
  }
  if (direction === 'desc') {
    return 'DESC';
  }
  throw new TypeError('A recording sort direction is required.');
}

function historyOrderBy(sortBy: HistorySortField | null, direction: SortDirection | null): string {
  if (sortBy === null && direction === null) {
    return 'r.recording_date DESC, r.recording_id DESC';
  }
  const order = sortDirectionSql(direction);
  if (sortBy === 'uploadedAt') {
    return `r.uploaded_at ${order} NULLS LAST, r.recording_id DESC`;
  }
  if (sortBy === 'filename') {
    return `lower(r.original_filename) ${order}, r.recording_id DESC`;
  }
  throw new TypeError('A supported recording sort field is required.');
}

/** The list statement for a role and a validated query, with its parameters. Exported for tests. */
export function buildHistoryStatements(
  context: AuthenticatedTenantContext,
  role: TenantRoleCode,
  query: HistoryQuery,
): { listSql: string; listValues: unknown[]; countSql: string; countValues: unknown[] } {
  const values: unknown[] = [context.organizationId, context.userId];
  const conditions: string[] = [BASE_CONDITIONS, visibilitySql(role)];
  const add = (condition: (placeholder: string) => string, value: unknown): void => {
    values.push(value);
    conditions.push(condition(`$${String(values.length)}`));
  };
  if (query.from !== null) {
    add((p) => `r.recording_date >= ${p}::date`, query.from);
  }
  if (query.to !== null) {
    add((p) => `r.recording_date <= ${p}::date`, query.to);
  }
  if (query.categoryId !== null) {
    add((p) => `r.category_id = ${p}::bigint`, query.categoryId);
  }
  if (query.productServiceId !== null) {
    add((p) => `r.product_service_id = ${p}::bigint`, query.productServiceId);
  }
  if (query.employeeId !== null) {
    add((p) => `r.employee_id = ${p}::uuid`, query.employeeId);
  }
  if (query.uploadStatus !== null) {
    add((p) => `r.upload_status = ${p}::text`, query.uploadStatus);
  }
  if (query.search !== null) {
    add(
      (p) =>
        `(strpos(lower(r.original_filename), lower(${p}::text)) > 0 OR ` +
        `strpos(lower(e.full_name), lower(${p}::text)) > 0 OR ` +
        `strpos(lower(e.employee_code), lower(${p}::text)) > 0 OR ` +
        `strpos(lower(COALESCE(r.customer_reference, '')), lower(${p}::text)) > 0)`,
      query.search,
    );
  }
  const where = conditions.join(' AND ');
  const countValues = [...values];
  values.push(query.pageSize, (query.page - 1) * query.pageSize);
  const limit = `$${String(values.length - 1)}::int`;
  const offset = `$${String(values.length)}::int`;
  return {
    listSql:
      `SELECT ${ROW_COLUMNS} ${ROW_JOINS}WHERE ${where} ` +
      `ORDER BY ${historyOrderBy(query.sortBy, query.sortDirection)} LIMIT ${limit} OFFSET ${offset}`,
    listValues: values,
    countSql: `SELECT count(*) AS total FROM public.call_recordings r WHERE ${where}`,
    countValues,
  };
}

/**
 * A role-scoped employee search for recording-history filter choices: each employee appears once
 * (GROUP BY the employee's key), only if the caller can see at least one of their recordings, in a
 * deterministic order (name without case, then id), at most EMPLOYEE_OPTIONS_LIMIT rows ($4).
 * GROUP BY is used instead of DISTINCT because PostgreSQL requires every ORDER BY expression of a
 * SELECT DISTINCT to be in the select list, and lower(e.full_name) is not.
 * The search ($3) is a literal substring: strpos has no wildcard characters, so '%' and '_' match
 * only themselves.
 */
export function buildEmployeeOptionsSql(role: TenantRoleCode): string {
  return (
    'SELECT e.employee_id, e.employee_code, e.full_name ' +
    'FROM public.call_recordings r ' +
    'JOIN public.employees e ON e.employee_id = r.employee_id AND e.organization_id = r.organization_id ' +
    `WHERE ${BASE_CONDITIONS} AND ${visibilitySql(role)} AND (` +
    'strpos(lower(e.full_name), lower($3::text)) > 0 OR ' +
    'strpos(lower(e.employee_code), lower($3::text)) > 0) ' +
    'GROUP BY e.employee_id, e.employee_code, e.full_name ' +
    'ORDER BY lower(e.full_name) ASC, e.employee_id ASC LIMIT $4::int'
  );
}

/** The detail statement for a role. $3 is the recording id. Exported for tests. */
export function buildDetailSql(role: TenantRoleCode): string {
  return (
    `SELECT ${ROW_COLUMNS}${DETAIL_EXTRA_COLUMNS} ${ROW_JOINS}` +
    `WHERE ${BASE_CONDITIONS} AND ${visibilitySql(role)} AND r.recording_id = $3::bigint`
  );
}

const isId = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
const isUploadStatus = (value: unknown): value is UploadStatus =>
  value === 'uploading' || value === 'uploaded' || value === 'failed';

const isoOrNull = (value: unknown): string | null | undefined => {
  if (value === null) {
    return null;
  }
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
};

const sizeOrNull = (value: unknown): number | null | undefined => {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value)) {
    return undefined;
  }
  const size = Number(value);
  return Number.isSafeInteger(size) ? size : undefined;
};

const textOrNull = (value: unknown): string | null | undefined =>
  value === null ? null : typeof value === 'string' ? value : undefined;

function toRecordingEmployeeOption(row: Readonly<Record<string, unknown>>): RecordingEmployeeOption {
  const employeeId = row['employee_id'];
  const employeeCode = row['employee_code'];
  const fullName = row['full_name'];
  if (!isValidEmployeeId(employeeId) || typeof employeeCode !== 'string' || typeof fullName !== 'string') {
    throw new UnexpectedRecordingRowError();
  }
  return { employeeId, employeeCode, fullName };
}

function toRecordingRow(row: Readonly<Record<string, unknown>>): RecordingRow {
  const recordingId = row['recording_id'];
  const employeeId = row['employee_id'];
  const employeeCode = row['employee_code'];
  const fullName = row['full_name'];
  const originalFilename = row['original_filename'];
  const recordingDate = row['recording_date'];
  const categoryName = row['category_name'];
  const productServiceName = row['product_service_name'];
  const customerReference = textOrNull(row['customer_reference']);
  const callOutcome = textOrNull(row['call_outcome']);
  const uploadStatus = row['upload_status'];
  const recordingStatus = textOrNull(row['recording_status']);
  const fileSizeBytes = sizeOrNull(row['file_size_bytes']);
  const uploadedAt = isoOrNull(row['uploaded_at']);
  const createdAt = isoOrNull(row['created_at']);
  if (
    !isId(recordingId) ||
    !isValidEmployeeId(employeeId) ||
    typeof employeeCode !== 'string' ||
    typeof fullName !== 'string' ||
    typeof originalFilename !== 'string' ||
    typeof recordingDate !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(recordingDate) ||
    typeof categoryName !== 'string' ||
    typeof productServiceName !== 'string' ||
    customerReference === undefined ||
    callOutcome === undefined ||
    !isUploadStatus(uploadStatus) ||
    recordingStatus === undefined ||
    fileSizeBytes === undefined ||
    uploadedAt === undefined ||
    createdAt === undefined ||
    createdAt === null
  ) {
    throw new UnexpectedRecordingRowError();
  }
  return {
    recordingId,
    employee: { employeeId, employeeCode, fullName },
    originalFilename,
    recordingDate,
    categoryName,
    productServiceName,
    customerReference,
    callOutcome,
    uploadStatus,
    recordingStatus,
    analysisStatus: 'pending',
    fileSizeBytes,
    uploadedAt,
    createdAt,
  };
}

function toRecordingDetail(row: Readonly<Record<string, unknown>>): RecordingDetail {
  const base = toRecordingRow(row);
  const description = textOrNull(row['description']);
  const consentVersion = row['consent_version'];
  const consentDeclaredAt = isoOrNull(row['consent_declared_at']);
  const contentType = row['mime_type'];
  if (
    description === undefined ||
    typeof consentVersion !== 'string' ||
    consentDeclaredAt === undefined ||
    consentDeclaredAt === null ||
    typeof contentType !== 'string'
  ) {
    throw new UnexpectedRecordingRowError();
  }
  return {
    ...base,
    description,
    consentVersion,
    consentDeclaredAt,
    contentType,
    durationSeconds: null,
    canPlay: base.uploadStatus === 'uploaded',
  };
}

function toTotal(rows: readonly Record<string, unknown>[]): number {
  const [row] = rows;
  const total = row?.['total'];
  if (rows.length !== 1 || typeof total !== 'string' || !/^[0-9]{1,15}$/.test(total)) {
    throw new UnexpectedRecordingRowError();
  }
  return Number(total);
}

export async function listVisibleRecordings(
  context: AuthenticatedTenantContext,
  role: TenantRoleCode,
  query: HistoryQuery,
): Promise<RecordingPage> {
  const statements = buildHistoryStatements(context, role, query);
  const { totalRows, rows } = await withTenantTransaction(context, async (client) => {
    const count = await client.query(statements.countSql, statements.countValues);
    const list = await client.query(statements.listSql, statements.listValues);
    return { totalRows: count.rows, rows: list.rows };
  });
  return {
    recordings: rows.map(toRecordingRow),
    page: query.page,
    pageSize: query.pageSize,
    total: toTotal(totalRows),
  };
}

/** Employees represented by recordings visible to the caller, for a role-scoped filter typeahead. */
export async function listVisibleRecordingEmployeeOptions(
  context: AuthenticatedTenantContext,
  role: TenantRoleCode,
  search: string,
): Promise<RecordingEmployeeOption[]> {
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(buildEmployeeOptionsSql(role), [
      context.organizationId,
      context.userId,
      search,
      EMPLOYEE_OPTIONS_LIMIT,
    ]);
    return result.rows;
  });
  return rows.map(toRecordingEmployeeOption);
}

/** The recording when the caller may see it, otherwise null (missing, hidden and deleted look the same). */
export async function getVisibleRecording(
  context: AuthenticatedTenantContext,
  role: TenantRoleCode,
  recordingId: string,
): Promise<RecordingDetail | null> {
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(buildDetailSql(role), [context.organizationId, context.userId, recordingId]);
    return result.rows;
  });
  const [row] = rows;
  if (rows.length === 0 || row === undefined) {
    return null;
  }
  if (rows.length !== 1) {
    throw new UnexpectedRecordingRowError();
  }
  return toRecordingDetail(row);
}
