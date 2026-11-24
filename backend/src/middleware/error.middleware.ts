/**
 * Central error handling (M0 Step 3).
 *
 * Every error response has the same shape:
 *   { "error": { "code": "NOT_FOUND", "message": "...", "requestId": "..." } }
 *
 * Clients never receive stack traces, SQL, database details, file paths, credentials or
 * secret values. Unexpected errors are logged with the central logger and answered with
 * a generic HTTP 500. Errors are logged ONLY as their type and code (safeErrorSummary):
 * never the message, stack trace, SQL, query parameters, detail/hint, file paths,
 * request/response objects, headers, cookies, bodies or credentials.
 */
import * as dns from 'node:dns';
import { constants as osConstants } from 'node:os';
import { getSystemErrorMap } from 'node:util';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { logger } from '../common/logger.js';

/**
 * An expected client error (4xx) raised by our own code. Its message IS sent to the
 * client, so it must be written for users and must never contain internal details.
 */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * A temporary failure of a backend dependency (for example the database during login),
 * raised by our own code. Answered with HTTP 503 and a fixed message; logged as its type only.
 */
export class ServiceUnavailableError extends Error {
  constructor() {
    super('The service is temporarily unavailable.');
    this.name = 'ServiceUnavailableError';
  }
}

interface SafeError {
  code: string;
  message: string;
}

/** Fixed, safe messages for client errors raised by libraries (for example invalid JSON). */
const CLIENT_ERRORS: Readonly<Record<number, SafeError>> = {
  400: { code: 'BAD_REQUEST', message: 'The request could not be processed.' },
  401: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
  403: { code: 'FORBIDDEN', message: 'You do not have permission to perform this action.' },
  404: { code: 'NOT_FOUND', message: 'The requested resource was not found.' },
  405: { code: 'METHOD_NOT_ALLOWED', message: 'This method is not allowed for this resource.' },
  408: { code: 'REQUEST_TIMEOUT', message: 'The request took too long.' },
  409: { code: 'CONFLICT', message: 'The request conflicts with the current state of the resource.' },
  413: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'The request content type is not supported.' },
  422: { code: 'UNPROCESSABLE_ENTITY', message: 'The request contains invalid data.' },
  429: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests. Please try again later.' },
};

const GENERIC_CLIENT_ERROR: SafeError = { code: 'BAD_REQUEST', message: 'The request could not be processed.' };
const INTERNAL_ERROR: SafeError = { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' };
const SERVICE_UNAVAILABLE: SafeError = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'The service is temporarily unavailable. Please try again later.',
};

const isClientStatus = (status: unknown): status is number =>
  typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 499;

/**
 * Returns the 4xx status of a client error raised by a library (for example the JSON
 * body parser), or undefined for anything else. The library's own message is NOT used.
 */
const libraryClientStatus = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  if ('expose' in error && error.expose === false) {
    return undefined;
  }
  const status = 'status' in error ? error.status : 'statusCode' in error ? error.statusCode : undefined;
  return isClientStatus(status) ? status : undefined;
};

const SAFE_NAME = /^[A-Za-z0-9_]{1,64}$/;

/*
 * Error codes that may be logged. Anything else is omitted, because a `code` property can
 * carry arbitrary data from a library. Only genuine codes are accepted:
 * - system error names known to this Node.js runtime;
 * - a fixed list of Node.js internal ERR_* codes this server can produce;
 * - PostgreSQL SQLSTATE codes whose two-character class is defined by PostgreSQL 18.
 */

/** Genuine system error names of this Node.js runtime: errno table, libuv errors and DNS codes. */
const SYSTEM_ERROR_CODES: ReadonlySet<string> = new Set([
  ...Object.keys(osConstants.errno),
  ...[...getSystemErrorMap().values()].map(([name]) => name),
  // Widened to unknown[] first: @types/node types the DNS code constants as string literals,
  // so narrowing the raw union directly to `string` does not type-check.
  ...(Object.values(dns) as unknown[]).filter(
    (value): value is string =>
      typeof value === 'string' && /^E[A-Z_]+$/.test(value),
  ),
]);

/** Node.js internal error codes that this server's startup, listen, response and logging paths can produce. */
const NODE_ERROR_CODES: ReadonlySet<string> = new Set([
  'ERR_MODULE_NOT_FOUND',
  'ERR_UNSUPPORTED_DIR_IMPORT',
  'ERR_UNKNOWN_FILE_EXTENSION',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_SERVER_ALREADY_LISTEN',
  'ERR_SERVER_NOT_RUNNING',
  'ERR_SOCKET_BAD_PORT',
  'ERR_HTTP_HEADERS_SENT',
  'ERR_HTTP_INVALID_HEADER_VALUE',
  'ERR_HTTP_INVALID_STATUS_CODE',
  'ERR_INVALID_CHAR',
  'ERR_STREAM_WRITE_AFTER_END',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ERR_INVALID_ARG_TYPE',
  'ERR_INVALID_ARG_VALUE',
  'ERR_OUT_OF_RANGE',
  'ERR_UNHANDLED_ERROR',
  'ERR_WORKER_INIT_FAILED',
]);

/** SQLSTATE classes defined by PostgreSQL 18. */
const POSTGRES_SQLSTATE_CLASSES: ReadonlySet<string> = new Set([
  '00', '01', '02', '03', '08', '09', '0A', '0B', '0F', '0L', '0P', '0Z', '10',
  '20', '21', '22', '23', '24', '25', '26', '27', '28', '2B', '2D', '2F',
  '34', '38', '39', '3B', '3D', '3F', '40', '42', '44', '53', '54', '55', '57', '58',
  'F0', 'HV', 'P0', 'XX',
]);

const isPostgresSqlstate = (code: string): boolean =>
  /^[0-9A-Z]{5}$/.test(code) &&
  POSTGRES_SQLSTATE_CLASSES.has(code.slice(0, 2));

const isLoggableErrorCode = (code: string): boolean =>
  code.length <= 64 &&
  (
    SYSTEM_ERROR_CODES.has(code) ||
    NODE_ERROR_CODES.has(code) ||
    isPostgresSqlstate(code)
  );

/** The only error information this middleware logs. */
interface SafeErrorSummary {
  type: string;
  code?: string;
}

/**
 * Error type (name) and, when it is a recognized error code (isLoggableErrorCode), its code
 * (for example a Node code such as ECONNRESET or a PostgreSQL SQLSTATE such as 23505).
 * Unrecognized codes are omitted. Nothing else is read from the error, so its message,
 * stack, SQL, parameters, detail or hint cannot be logged.
 */
const safeErrorSummary = (error: unknown): SafeErrorSummary => {
  const type = error instanceof Error && SAFE_NAME.test(error.name) ? error.name : typeof error;
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    isLoggableErrorCode(error.code)
      ? error.code
      : undefined;
  return code === undefined ? { type } : { type, code };
};

const requestIdOf = (res: Response): string | undefined => {
  const value = res.getHeader('X-Request-Id');
  return typeof value === 'string' ? value : undefined;
};

const sendError = (res: Response, status: number, body: SafeError): void => {
  const requestId = requestIdOf(res);
  res.status(status).json({ error: requestId === undefined ? body : { ...body, requestId } });
};

/** Unknown routes: a JSON 404 instead of Express's default HTML page. */
export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new HttpError(404, 'NOT_FOUND', 'The requested resource was not found.'));
};

/**
 * Must be registered last, after all routes and the 404 handler.
 *
 * Express recognizes an error handler by its FOUR parameters, so `_next` must stay in the
 * signature even though it is never called. The error is never passed on to Express:
 * Express's default final handler (express 5.3.0 lib/application.js, finalhandler 2.1.1)
 * prints the raw error with console.error outside the test environment, which would
 * bypass the sanitized logger.
 */
export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  if (res.headersSent) {
    // Part of the response has already been sent, so no error response can follow.
    // Log once (sanitized), then close the connection ourselves, as Express's final
    // handler would, but without its console output. If the response was already
    // ended completely, there is nothing left to cut off and the connection is left
    // to normal keep-alive handling.
    logger.error(
      { error: safeErrorSummary(error), requestId: requestIdOf(res), method: req.method, path: req.path },
      'Error after response headers were sent',
    );
    if (!res.writableEnded) {
      res.destroy();
    }
    return;
  }

  if (error instanceof HttpError && isClientStatus(error.statusCode)) {
    sendError(res, error.statusCode, { code: error.code, message: error.message });
    return;
  }

  if (error instanceof ServiceUnavailableError) {
    logger.error(
      { error: safeErrorSummary(error), requestId: requestIdOf(res), method: req.method, path: req.path },
      'Service temporarily unavailable',
    );
    sendError(res, 503, SERVICE_UNAVAILABLE);
    return;
  }

  const clientStatus = libraryClientStatus(error);
  if (clientStatus !== undefined) {
    sendError(res, clientStatus, CLIENT_ERRORS[clientStatus] ?? GENERIC_CLIENT_ERROR);
    return;
  }

  logger.error(
    { error: safeErrorSummary(error), requestId: requestIdOf(res), method: req.method, path: req.path },
    'Unexpected error while processing request',
  );
  sendError(res, 500, INTERNAL_ERROR);
};
