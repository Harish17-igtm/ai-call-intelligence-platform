/**
 * Recordings API handlers (Day 3, C10). They run after authenticate, requireTenantContext and
 * requireRoles('EMPLOYEE') (src/routes/recordings.routes.ts): only employees may upload and see
 * their own upload history (approved permissions recordings.upload and recordings.read.own).
 *
 * POST /api/recordings answers:
 * - 201 { recording: RecordingSummary } when the file is stored and the row is 'uploaded';
 * - 400 no file, unexpected or repeated fields, or an unreadable/interrupted upload;
 * - 403 the user has no active employee record;
 * - 409 the same file was already uploaded in the organization (CONFLICT), or the upload would exceed
 *   the plan's storage limit (LIMIT_EXCEEDED);
 * - 413 the file is larger than the limit;
 * - 415 not a multipart upload, or not an MP3/WAV/M4A/AAC file (extension and first bytes);
 * - 422 invalid details, an empty file, a file name that is not allowed, no consent, a future
 *   call date, or a category/product that is not active in the organization;
 * - 503 the database or the recording storage could not be used (the row is then 'failed').
 * GET /api/recordings/mine answers 200 { recordings: RecordingSummary[] } or 503.
 *
 * A response never contains the bucket, the object key or a URL. The temporary file is always
 * deleted. When an upload is refused before its body was fully read, the connection is closed
 * after the answer, so the rest of the body is not read.
 */
import type { RequestHandler, Response } from 'express';
import { logger } from '../../common/logger.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import { readAudioDurationSeconds } from '../../storage/audio-duration.js';
import { MAX_RECORDING_BYTES } from '../../storage/audio-format.js';
import { getRecordingStore } from '../../storage/s3.service.js';
import { StorageError } from '../../storage/storage-errors.js';
import {
  DuplicateRecordingError,
  type RecordingSummary,
  type RecordingUpload,
  RecordingLookupError,
  StorageLimitExceededError,
  UploaderNotEmployeeError,
  listOwnRecordings,
  uploadRecording,
} from './recordings.service.js';
import {
  type FieldsProblem,
  type FileProblem,
  checkRecordingFields,
  checkRecordingFile,
} from './recordings.validation.js';
import { type ReceivedUpload, UploadRejectedError, receiveRecordingUpload } from './upload-parser.js';

export const FILE_MISSING_MESSAGE = 'Choose an audio file to upload.';
export const INVALID_FILENAME_MESSAGE = 'The file name is not allowed. Use a name of at most 255 characters.';
export const UNSUPPORTED_FORMAT_MESSAGE = 'Only MP3, WAV, M4A and AAC audio files can be uploaded.';
export const EMPTY_FILE_MESSAGE = 'The audio file is empty.';
export const SIGNATURE_MISMATCH_MESSAGE = 'The file content does not match an MP3, WAV, M4A or AAC audio file.';
export const CONSENT_MISSING_MESSAGE = 'Confirm the recording consent declaration before uploading.';
export const INVALID_FIELDS_MESSAGE =
  'Check the recording details: the call date, call category and product or service are required.';
export const FUTURE_DATE_MESSAGE = 'The call date cannot be in the future.';
export const INVALID_LOOKUP_MESSAGE = 'Choose an active call category and product or service.';
export const NO_EMPLOYEE_RECORD_MESSAGE = 'Your account has no active employee record, so it cannot upload recordings.';
export const DUPLICATE_RECORDING_MESSAGE = 'This recording has already been uploaded.';
export const STORAGE_LIMIT_MESSAGE = "Your plan's storage limit has been reached. Please contact your platform administrator.";

const FILE_ERRORS: Readonly<Record<FileProblem, HttpError>> = {
  file_missing: new HttpError(400, 'BAD_REQUEST', FILE_MISSING_MESSAGE),
  invalid_filename: new HttpError(422, 'UNPROCESSABLE_ENTITY', INVALID_FILENAME_MESSAGE),
  unsupported_format: new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', UNSUPPORTED_FORMAT_MESSAGE),
  empty_file: new HttpError(422, 'UNPROCESSABLE_ENTITY', EMPTY_FILE_MESSAGE),
  signature_mismatch: new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', SIGNATURE_MISMATCH_MESSAGE),
};

const FIELD_ERRORS: Readonly<Record<FieldsProblem, HttpError>> = {
  consent_missing: new HttpError(422, 'UNPROCESSABLE_ENTITY', CONSENT_MISSING_MESSAGE),
  invalid_fields: new HttpError(422, 'UNPROCESSABLE_ENTITY', INVALID_FIELDS_MESSAGE),
  future_date: new HttpError(422, 'UNPROCESSABLE_ENTITY', FUTURE_DATE_MESSAGE),
};

const SAFE_NAME = /^[A-Za-z0-9_]{1,64}$/;

const requestIdOf = (res: Response): string | undefined => {
  const value = res.getHeader('X-Request-Id');
  return typeof value === 'string' ? value : undefined;
};

/** Checks the received file and fields; throws the matching HttpError. */
function checkUpload(upload: ReceivedUpload, now: Date): RecordingUpload {
  const file = checkRecordingFile(upload.file);
  if (!file.ok) {
    throw FILE_ERRORS[file.problem];
  }
  const fields = checkRecordingFields(upload.fields, now);
  if (!fields.ok) {
    throw FIELD_ERRORS[fields.problem];
  }
  return { fields: fields.value, file: file.value };
}

/** Maps a failure to the answer for the client; logs storage and unexpected failures safely. */
function toClientError(error: unknown, res: Response): Error {
  if (error instanceof HttpError) {
    return error;
  }
  if (error instanceof UploadRejectedError) {
    return new HttpError(error.statusCode, error.code, error.message);
  }
  if (error instanceof UploaderNotEmployeeError) {
    return new HttpError(403, 'FORBIDDEN', NO_EMPLOYEE_RECORD_MESSAGE);
  }
  if (error instanceof RecordingLookupError) {
    return new HttpError(422, 'UNPROCESSABLE_ENTITY', INVALID_LOOKUP_MESSAGE);
  }
  if (error instanceof DuplicateRecordingError) {
    return new HttpError(409, 'CONFLICT', DUPLICATE_RECORDING_MESSAGE);
  }
  if (error instanceof StorageLimitExceededError) {
    return new HttpError(409, 'LIMIT_EXCEEDED', STORAGE_LIMIT_MESSAGE);
  }
  if (error instanceof StorageError) {
    logger.warn(
      { requestId: requestIdOf(res), storageFailure: error.kind, ...error.diagnostic },
      'Recording storage request failed',
    );
  } else {
    const errorType = error instanceof Error && SAFE_NAME.test(error.name) ? error.name : typeof error;
    logger.warn({ requestId: requestIdOf(res), errorType }, 'Recording upload failed');
  }
  return new ServiceUnavailableError();
}

/** POST /api/recordings (multipart/form-data) */
export const uploadRecordingHandler: RequestHandler = async (req, res, next) => {
  const context = getTenantContext(req);
  let upload: ReceivedUpload | undefined;
  try {
    upload = await receiveRecordingUpload(req, { maxFileBytes: MAX_RECORDING_BYTES });
    const checked = checkUpload(upload, new Date());
    // The length of the recording is measured from the file (null when it cannot be read: the upload is never refused for that).
    const durationSeconds = await readAudioDurationSeconds(checked.file.path, checked.file.extension);
    const recording = await uploadRecording(context, { ...checked, durationSeconds }, getRecordingStore());
    res.status(201).json({ recording });
  } catch (error: unknown) {
    if (!req.complete) {
      res.set('Connection', 'close');
    }
    next(toClientError(error, res));
  } finally {
    await upload?.cleanup();
  }
};

/** GET /api/recordings/mine */
export const listMyRecordingsHandler: RequestHandler = async (req, res, next) => {
  const context = getTenantContext(req);
  let recordings: RecordingSummary[];
  try {
    recordings = await listOwnRecordings(context);
  } catch {
    next(new ServiceUnavailableError());
    return;
  }
  res.status(200).json({ recordings });
};
