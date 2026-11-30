/**
 * Recording history, detail and playback handlers (Day 4, C13/C14). They run after authenticate,
 * requireTenantContext and requireRoles('COMPANY_ADMIN', 'MANAGER', 'EMPLOYEE')
 * (src/routes/recordings.routes.ts). What each role may see is decided in SQL by the shared rule in
 * recordings-scope.ts; nothing here trusts the browser.
 *
 * GET  /api/recordings                        200 { recordings, page, pageSize, total }
 * GET  /api/recordings/employee-options       200 { employees }
 * GET  /api/recordings/:recordingId           200 { recording }
 * POST /api/recordings/:recordingId/playback-url
 *                                             200 { playback: { url, expiresAt, expiresInSeconds, contentType } }
 * Answers: 400 invalid query or id (fixed message); 404 the recording does not exist, is deleted or
 * is not visible (all three look identical); 409 the upload is not 'uploaded'; 503 the database,
 * the audit log or the storage cannot be used (generic message, no link, no audit event).
 * Never returned or logged: the bucket, the object key, credentials; the playback link is never logged.
 */
import type { RequestHandler, Response } from 'express';
import { logger } from '../../common/logger.js';
import { getAuthContext } from '../../middleware/authentication.middleware.js';
import type { TenantRoleCode } from '../../middleware/authorization.middleware.js';
import { HttpError, ServiceUnavailableError } from '../../middleware/error.middleware.js';
import { getTenantContext } from '../../middleware/tenant.middleware.js';
import { getRecordingStore } from '../../storage/s3.service.js';
import { getPlaybackUrlSigner } from '../../storage/signed-url.service.js';
import { StorageError } from '../../storage/storage-errors.js';
import {
  RecordingNotFoundError,
  RecordingNotPlayableError,
  issuePlaybackUrl,
} from './recording-playback.service.js';
import {
  getVisibleRecording,
  listVisibleRecordingEmployeeOptions,
  listVisibleRecordings,
} from './recordings-history.service.js';
import { isRecordingId, parseEmployeeOptionsQuery, parseHistoryQuery } from './recordings-query.validation.js';

export const INVALID_QUERY_MESSAGE = 'The request parameters are not valid.';
export const INVALID_RECORDING_ID_MESSAGE = 'The recording id is not valid.';
export const RECORDING_NOT_FOUND_MESSAGE = 'The recording was not found.';
export const NOT_PLAYABLE_MESSAGE = 'This recording is not ready for playback.';

const SAFE_NAME = /^[A-Za-z0-9_]{1,64}$/;

const requestIdOf = (res: Response): string | undefined => {
  const value = res.getHeader('X-Request-Id');
  return typeof value === 'string' ? value : undefined;
};

/** The caller's role as the database reports it for this request (authenticate), narrowed to a tenant role. */
function roleOf(req: Parameters<RequestHandler>[0]): TenantRoleCode {
  const { roleCode } = getAuthContext(req);
  if (roleCode === 'COMPANY_ADMIN' || roleCode === 'MANAGER' || roleCode === 'EMPLOYEE') {
    return roleCode;
  }
  throw new TypeError('Unsupported role for recordings.');
}

function logFailure(error: unknown, res: Response, message: string): void {
  if (error instanceof StorageError) {
    logger.warn({ requestId: requestIdOf(res), storageFailure: error.kind, ...error.diagnostic }, message);
    return;
  }
  const errorType = error instanceof Error && SAFE_NAME.test(error.name) ? error.name : typeof error;
  logger.warn({ requestId: requestIdOf(res), errorType }, message);
}

/** GET /api/recordings */
export const listRecordingsHandler: RequestHandler = async (req, res, next) => {
  const parsed = parseHistoryQuery(req.query, new Date());
  if (!parsed.ok) {
    next(new HttpError(400, 'BAD_REQUEST', INVALID_QUERY_MESSAGE));
    return;
  }
  try {
    const page = await listVisibleRecordings(getTenantContext(req), roleOf(req), parsed.value);
    res.status(200).json(page);
  } catch (error: unknown) {
    logFailure(error, res, 'Recording history failed');
    next(new ServiceUnavailableError());
  }
};

/** GET /api/recordings/employee-options */
export const listRecordingEmployeeOptionsHandler: RequestHandler = async (req, res, next) => {
  const parsed = parseEmployeeOptionsQuery(req.query);
  if (!parsed.ok) {
    next(new HttpError(400, 'BAD_REQUEST', INVALID_QUERY_MESSAGE));
    return;
  }
  try {
    const employees = await listVisibleRecordingEmployeeOptions(getTenantContext(req), roleOf(req), parsed.value);
    res.status(200).json({ employees });
  } catch (error: unknown) {
    logFailure(error, res, 'Recording employee options failed');
    next(new ServiceUnavailableError());
  }
};

/** GET /api/recordings/:recordingId */
export const getRecordingHandler: RequestHandler = async (req, res, next) => {
  const { recordingId } = req.params;
  if (!isRecordingId(recordingId)) {
    next(new HttpError(400, 'BAD_REQUEST', INVALID_RECORDING_ID_MESSAGE));
    return;
  }
  try {
    const recording = await getVisibleRecording(getTenantContext(req), roleOf(req), recordingId);
    if (recording === null) {
      next(new HttpError(404, 'NOT_FOUND', RECORDING_NOT_FOUND_MESSAGE));
      return;
    }
    res.status(200).json({ recording });
  } catch (error: unknown) {
    logFailure(error, res, 'Recording detail failed');
    next(new ServiceUnavailableError());
  }
};

/** POST /api/recordings/:recordingId/playback-url */
export const playbackUrlHandler: RequestHandler = async (req, res, next) => {
  const { recordingId } = req.params;
  if (!isRecordingId(recordingId)) {
    next(new HttpError(400, 'BAD_REQUEST', INVALID_RECORDING_ID_MESSAGE));
    return;
  }
  try {
    const playback = await issuePlaybackUrl(getTenantContext(req), roleOf(req), recordingId, {
      store: getRecordingStore(),
      signer: getPlaybackUrlSigner(),
    });
    res.status(200).json({ playback });
  } catch (error: unknown) {
    if (error instanceof RecordingNotFoundError) {
      next(new HttpError(404, 'NOT_FOUND', RECORDING_NOT_FOUND_MESSAGE));
      return;
    }
    if (error instanceof RecordingNotPlayableError) {
      next(new HttpError(409, 'CONFLICT', NOT_PLAYABLE_MESSAGE));
      return;
    }
    logFailure(error, res, 'Recording playback failed');
    next(new ServiceUnavailableError());
  }
};
