/**
 * Recordings service (Day 3, C10): store an uploaded recording, and list the signed-in employee's
 * own uploads (SRS 4.1 "upload history", approved permission recordings.read.own).
 *
 * Upload sequence (no audio object ever exists without its database row):
 *   1. One tenant transaction checks that the uploader has an ACTIVE employee record, that the
 *      category and the product/service are active in the organization, and that the same file
 *      (SHA-256) has not already been uploaded in the organization (owner decision D3-4). It then
 *      creates the call_recordings row with upload_status 'uploading' and a server-generated key.
 *      If any check fails, nothing is saved.
 *   2. The file is stored in the private bucket, and its stored size is read back and compared.
 *   3. A second transaction marks the row 'uploaded' (with upload time and processing status
 *      'uploaded', as migration 006 requires).
 * If step 2 or 3 fails, the object is deleted (best effort, two attempts) and the row is marked
 * 'failed' with a fixed reason code; the original error is then passed on. If that clean-up
 * itself fails, one sanitized log entry with the recording id is written. A crash between the
 * steps leaves a row in 'uploading' that names its key; a later clean-up job can finish it.
 *
 * Every query runs in withTenantTransaction with the authenticated tenant context, so Row-Level
 * Security limits it to the organization. The organization, employee and uploader are taken only
 * from that context, never from the request. Explicit organization conditions repeat what RLS
 * enforces. Rows are validated before they are returned; an unexpected shape fails closed.
 */
import { logger } from '../../common/logger.js';
import { type AuthenticatedTenantContext, type TransactionQueryClient, withTenantTransaction } from '../../database/connection.js';
import type { AudioExtension } from '../../storage/audio-format.js';
import { generateRecordingKey } from '../../storage/object-key.js';
import type { RecordingStore } from '../../storage/s3.service.js';
import { StorageIntegrityError } from '../../storage/storage-errors.js';
import { CONSENT_VERSION, type CheckedRecordingFile, type RecordingFields } from './recordings.validation.js';

/** Own uploads returned by the history list. */
export const MAX_OWN_RECORDINGS = 20;

export const FIND_UPLOADER_EMPLOYEE_SQL =
  'SELECT employee_id FROM public.employees ' +
  "WHERE organization_id = $1 AND user_id = $2 AND employment_status = 'active'";

export const FIND_ACTIVE_CATEGORY_SQL =
  'SELECT category_name FROM public.call_categories ' +
  "WHERE organization_id = $1 AND category_id = $2 AND status = 'active'";

export const FIND_ACTIVE_PRODUCT_SERVICE_SQL =
  'SELECT product_service_name FROM public.product_services ' +
  "WHERE organization_id = $1 AND product_service_id = $2 AND status = 'active'";

export const FIND_UPLOADED_DUPLICATE_SQL =
  'SELECT recording_id FROM public.call_recordings ' +
  "WHERE organization_id = $1 AND file_sha256 = $2 AND upload_status = 'uploaded' AND deleted_at IS NULL LIMIT 1";

/**
 * Plan limit on storage (design: docs/SUPER_ADMIN/limit-enforcement-design.md, phase 2). The organization's current subscription limit
 * (NULL = unlimited, no row = no subscription = unlimited) and the bytes already in use: recordings that are not deleted and are
 * stored ('uploaded') or are being stored right now ('uploading' for at most 30 minutes, so a crashed upload cannot hold space for ever).
 * Failed uploads have no stored object and do not count. The tenant role can read only its own subscription row (migration 012, RLS).
 */
export const IN_FLIGHT_UPLOAD_MINUTES = 30;
export const STORAGE_LIMIT_SQL =
  'SELECT s.storage_limit_bytes, ' +
  '(SELECT coalesce(sum(r.file_size_bytes), 0) FROM public.call_recordings r WHERE r.organization_id = $1 AND r.deleted_at IS NULL ' +
  `AND (r.upload_status = 'uploaded' OR (r.upload_status = 'uploading' AND r.created_at > now() - interval '${String(IN_FLIGHT_UPLOAD_MINUTES)} minutes'))) AS used_bytes ` +
  'FROM public.organization_subscriptions s ' +
  "WHERE s.organization_id = $1 AND s.status IN ('trial', 'active', 'suspended')";

/** Same lock function as the employees service, with this module's own key: uploads of one organization are checked one at a time. */
export const RECORDINGS_LOCK_SQL = 'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))';
const RECORDINGS_LOCK_KEY_PREFIX = 'recordings.write:';

export const INSERT_UPLOADING_RECORDING_SQL =
  'INSERT INTO public.call_recordings (' +
  'organization_id, employee_id, uploaded_by_user_id, original_filename, recording_date, ' +
  'customer_reference, category_id, product_service_id, call_outcome, ' +
  'consent_declared_at, consent_version, storage_provider, storage_bucket, storage_key, ' +
  'mime_type, file_extension, file_size_bytes, file_sha256, duration_seconds' +
  ') VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP, $10, $11, $12, $13, $14, $15, $16, $17, $18) ' +
  'RETURNING recording_id';

const SUMMARY_COLUMNS =
  "recording_id, original_filename, to_char(recording_date, 'YYYY-MM-DD') AS recording_date, " +
  'upload_status, recording_status, file_size_bytes, uploaded_at, created_at';

export const MARK_RECORDING_UPLOADED_SQL =
  'UPDATE public.call_recordings ' +
  "SET upload_status = 'uploaded', uploaded_at = CURRENT_TIMESTAMP, recording_status = 'uploaded' " +
  "WHERE organization_id = $1 AND recording_id = $2 AND upload_status = 'uploading' " +
  `RETURNING ${SUMMARY_COLUMNS}`;

export const MARK_RECORDING_FAILED_SQL =
  'UPDATE public.call_recordings ' +
  "SET upload_status = 'failed', upload_failure_reason = $3 " +
  "WHERE organization_id = $1 AND recording_id = $2 AND upload_status = 'uploading'";

export const LIST_OWN_RECORDINGS_SQL =
  'SELECT r.recording_id, r.original_filename, ' +
  "to_char(r.recording_date, 'YYYY-MM-DD') AS recording_date, " +
  'c.category_name, p.product_service_name, r.upload_status, r.recording_status, ' +
  'r.file_size_bytes, r.uploaded_at, r.created_at ' +
  'FROM public.call_recordings r ' +
  'JOIN public.call_categories c ON c.category_id = r.category_id AND c.organization_id = r.organization_id ' +
  'JOIN public.product_services p ON p.product_service_id = r.product_service_id AND p.organization_id = r.organization_id ' +
  'WHERE r.organization_id = $1 AND r.uploaded_by_user_id = $2 AND r.deleted_at IS NULL ' +
  `ORDER BY r.created_at DESC, r.recording_id DESC LIMIT ${String(MAX_OWN_RECORDINGS)}`;

/** Fixed reason codes stored in call_recordings.upload_failure_reason. */
export type UploadFailureReason = 'storage_upload_failed' | 'database_update_failed';

export type UploadStatus = 'uploading' | 'uploaded' | 'failed';

export interface RecordingSummary {
  readonly recordingId: string;
  readonly originalFilename: string;
  /** YYYY-MM-DD */
  readonly recordingDate: string;
  readonly categoryName: string;
  readonly productServiceName: string;
  readonly uploadStatus: UploadStatus;
  readonly recordingStatus: string | null;
  readonly fileSizeBytes: number | null;
  /** ISO 8601, or null while not uploaded. */
  readonly uploadedAt: string | null;
  /** ISO 8601 */
  readonly createdAt: string;
}

export interface RecordingUpload {
  readonly fields: RecordingFields;
  readonly file: CheckedRecordingFile;
  /** Seconds measured from the file by the controller (audio-duration.ts); null/absent when it could not be measured. Never blocks an upload. */
  readonly durationSeconds?: number | null;
}

export interface UploadRecordingOptions {
  /** Creates the object key; tests replace it. */
  readonly newKey?: (organizationId: string, extension: AudioExtension) => string;
}

/** The signed-in user has no ACTIVE employee record in the organization. */
export class UploaderNotEmployeeError extends Error {
  constructor() {
    super('The signed-in user has no active employee record.');
    this.name = 'UploaderNotEmployeeError';
  }
}

/** The category or the product/service does not exist in the organization or is not active. */
export class RecordingLookupError extends Error {
  constructor() {
    super('The call category or the product/service is not available.');
    this.name = 'RecordingLookupError';
  }
}

/** The upload would take the organization over its plan's storage limit. Nothing was saved. */
export class StorageLimitExceededError extends Error {
  constructor() {
    super('The storage limit of the plan has been reached.');
    this.name = 'StorageLimitExceededError';
  }
}

/** The same file content was already uploaded in the organization. */
export class DuplicateRecordingError extends Error {
  constructor() {
    super('This recording has already been uploaded.');
    this.name = 'DuplicateRecordingError';
  }
}

/** The database returned a row in an unexpected shape. Contains no row data. */
export class UnexpectedRecordingRowError extends Error {
  constructor() {
    super('The recording data could not be read.');
    this.name = 'UnexpectedRecordingRowError';
  }
}

const UPLOAD_STATUSES: ReadonlySet<string> = new Set(['uploading', 'uploaded', 'failed']);
const isUploadStatus = (value: unknown): value is UploadStatus => typeof value === 'string' && UPLOAD_STATUSES.has(value);
const isIdText = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);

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

function toRecordingSummary(row: Readonly<Record<string, unknown>>, names?: { category: string; product: string }): RecordingSummary {
  const recordingId = row['recording_id'];
  const originalFilename = row['original_filename'];
  const recordingDate = row['recording_date'];
  const categoryName = names?.category ?? row['category_name'];
  const productServiceName = names?.product ?? row['product_service_name'];
  const uploadStatus = row['upload_status'];
  const recordingStatus = row['recording_status'];
  const fileSizeBytes = sizeOrNull(row['file_size_bytes']);
  const uploadedAt = isoOrNull(row['uploaded_at']);
  const createdAt = isoOrNull(row['created_at']);
  if (
    !isIdText(recordingId) ||
    typeof originalFilename !== 'string' ||
    typeof recordingDate !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(recordingDate) ||
    typeof categoryName !== 'string' ||
    typeof productServiceName !== 'string' ||
    !isUploadStatus(uploadStatus) ||
    (recordingStatus !== null && typeof recordingStatus !== 'string') ||
    fileSizeBytes === undefined ||
    uploadedAt === undefined ||
    createdAt === undefined ||
    createdAt === null
  ) {
    throw new UnexpectedRecordingRowError();
  }
  return {
    recordingId,
    originalFilename,
    recordingDate,
    categoryName,
    productServiceName,
    uploadStatus,
    recordingStatus,
    fileSizeBytes,
    uploadedAt,
    createdAt,
  };
}

const singleText = (rows: readonly Record<string, unknown>[], column: string): string | null => {
  const [row] = rows;
  if (rows.length !== 1 || row === undefined) {
    return null;
  }
  const value = row[column];
  return typeof value === 'string' ? value : null;
};

interface ReservedRecording {
  readonly recordingId: string;
  readonly categoryName: string;
  readonly productServiceName: string;
}

/** Step 1: all checks and the 'uploading' row, in one transaction. */
/** A BIGINT (or numeric) value from the database as a bigint; anything else is unexpected data. */
function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if ((typeof value === 'number' && Number.isSafeInteger(value)) || (typeof value === 'string' && /^\d{1,19}$/.test(value))) {
    return BigInt(value);
  }
  throw new UnexpectedRecordingRowError();
}

/**
 * Refuses an upload that would take the organization over its plan's storage limit (used + this file > limit; a file that exactly
 * fills the limit is allowed). Only NEW uploads are blocked: nothing is deleted when a limit is lowered. An organization without a
 * limit takes no lock and sees no change. With a limit, the organization's uploads are checked one at a time (advisory lock), so
 * two concurrent uploads cannot both pass the same remaining space. An unreadable answer fails closed.
 */
async function requireStorageCapacity(
  client: TransactionQueryClient,
  organizationId: string,
  newFileBytes: number,
): Promise<void> {
  const read = async (): Promise<{ limit: bigint; used: bigint } | null> => {
    const result = await client.query(STORAGE_LIMIT_SQL, [organizationId]);
    if (result.rows.length === 0) {
      return null; // no current subscription: unlimited
    }
    const row = result.rows[0];
    if (result.rows.length !== 1 || row === undefined) {
      throw new UnexpectedRecordingRowError();
    }
    if (row['storage_limit_bytes'] === null) {
      return null; // unlimited
    }
    return { limit: toBigInt(row['storage_limit_bytes']), used: toBigInt(row['used_bytes']) };
  };
  if ((await read()) === null) {
    return;
  }
  await client.query(RECORDINGS_LOCK_SQL, [`${RECORDINGS_LOCK_KEY_PREFIX}${organizationId}`]);
  const locked = await read(); // read again under the lock: another upload may have been reserved meanwhile
  if (locked === null) {
    return;
  }
  if (!Number.isSafeInteger(newFileBytes) || newFileBytes < 0) {
    throw new UnexpectedRecordingRowError();
  }
  if (locked.used + BigInt(newFileBytes) > locked.limit) {
    throw new StorageLimitExceededError();
  }
}

async function reserveRecording(
  context: AuthenticatedTenantContext,
  upload: RecordingUpload,
  store: RecordingStore,
  key: string,
): Promise<ReservedRecording> {
  const { organizationId, userId } = context;
  const { fields, file } = upload;
  return withTenantTransaction(context, async (client) => {
    const employee = await client.query(FIND_UPLOADER_EMPLOYEE_SQL, [organizationId, userId]);
    const employeeId = singleText(employee.rows, 'employee_id');
    if (employeeId === null) {
      throw new UploaderNotEmployeeError();
    }
    const category = await client.query(FIND_ACTIVE_CATEGORY_SQL, [organizationId, fields.categoryId]);
    const categoryName = singleText(category.rows, 'category_name');
    const product = await client.query(FIND_ACTIVE_PRODUCT_SERVICE_SQL, [organizationId, fields.productServiceId]);
    const productServiceName = singleText(product.rows, 'product_service_name');
    if (categoryName === null || productServiceName === null) {
      throw new RecordingLookupError();
    }
    const duplicate = await client.query(FIND_UPLOADED_DUPLICATE_SQL, [organizationId, file.sha256]);
    if (duplicate.rows.length > 0) {
      throw new DuplicateRecordingError();
    }
    await requireStorageCapacity(client, organizationId, file.sizeBytes);
    const inserted = await client.query(INSERT_UPLOADING_RECORDING_SQL, [
      organizationId,
      employeeId,
      userId,
      file.originalFilename,
      fields.recordingDate,
      fields.customerReference,
      fields.categoryId,
      fields.productServiceId,
      fields.callOutcome,
      CONSENT_VERSION,
      store.target.provider,
      store.target.bucket,
      key,
      file.mimeType,
      file.extension,
      file.sizeBytes,
      file.sha256,
      upload.durationSeconds ?? null,
    ]);
    const recordingId = singleText(inserted.rows, 'recording_id');
    if (recordingId === null || !isIdText(recordingId)) {
      throw new UnexpectedRecordingRowError();
    }
    return { recordingId, categoryName, productServiceName };
  });
}

/** Removes the object and marks the row failed, both best effort. Never throws. */
async function abandonUpload(
  context: AuthenticatedTenantContext,
  store: RecordingStore,
  recordingId: string,
  key: string,
  reason: UploadFailureReason,
): Promise<void> {
  let objectRemoved = false;
  for (let attempt = 1; attempt <= 2 && !objectRemoved; attempt += 1) {
    try {
      await store.deleteRecordingObject(context.organizationId, key);
      objectRemoved = true;
    } catch {
      // Tried again once; reported below.
    }
  }
  let rowMarked = false;
  try {
    await withTenantTransaction(context, async (client) => {
      await client.query(MARK_RECORDING_FAILED_SQL, [context.organizationId, recordingId, reason]);
    });
    rowMarked = true;
  } catch {
    // Reported below.
  }
  if (!objectRemoved || !rowMarked) {
    logger.error({ recordingId, reason, objectRemoved, rowMarked }, 'Recording upload clean-up incomplete');
  }
}

export async function uploadRecording(
  context: AuthenticatedTenantContext,
  upload: RecordingUpload,
  store: RecordingStore,
  options: UploadRecordingOptions = {},
): Promise<RecordingSummary> {
  const newKey = options.newKey ?? ((organizationId: string, extension: AudioExtension) => generateRecordingKey(organizationId, extension));
  const key = newKey(context.organizationId, upload.file.extension);

  const reserved = await reserveRecording(context, upload, store, key);

  try {
    await store.putRecordingObject({
      organizationId: context.organizationId,
      key,
      filePath: upload.file.path,
      sizeBytes: upload.file.sizeBytes,
      contentType: upload.file.mimeType,
    });
    const stored = await store.headRecordingObject(context.organizationId, key);
    if (stored === null || stored.sizeBytes !== upload.file.sizeBytes) {
      throw new StorageIntegrityError();
    }
  } catch (error: unknown) {
    await abandonUpload(context, store, reserved.recordingId, key, 'storage_upload_failed');
    throw error;
  }

  let rows: readonly Record<string, unknown>[];
  try {
    rows = await withTenantTransaction(context, async (client) => {
      const result = await client.query(MARK_RECORDING_UPLOADED_SQL, [context.organizationId, reserved.recordingId]);
      return result.rows;
    });
    if (rows.length !== 1) {
      throw new UnexpectedRecordingRowError();
    }
  } catch (error: unknown) {
    await abandonUpload(context, store, reserved.recordingId, key, 'database_update_failed');
    throw error;
  }
  const [row] = rows;
  if (row === undefined) {
    throw new UnexpectedRecordingRowError();
  }
  return toRecordingSummary(row, { category: reserved.categoryName, product: reserved.productServiceName });
}

export async function listOwnRecordings(context: AuthenticatedTenantContext): Promise<RecordingSummary[]> {
  const rows = await withTenantTransaction(context, async (client) => {
    const result = await client.query(LIST_OWN_RECORDINGS_SQL, [context.organizationId, context.userId]);
    return result.rows;
  });
  return rows.map((row) => toRecordingSummary(row));
}
