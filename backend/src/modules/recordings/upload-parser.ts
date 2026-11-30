/**
 * Reads ONE recording upload (multipart/form-data) as a stream (Day 3, C10).
 *
 * - The audio file is written to a new, private temporary folder while its size and SHA-256 are
 *   computed and its first bytes are kept for the format check. It is never held in memory as a
 *   whole and never trusted: its type and name are checked afterwards (recordings.validation.ts).
 * - Limits: exactly one file, in the field AUDIO_FILE_FIELD, of at most `maxFileBytes`; at most
 *   MAX_TEXT_FIELDS text fields of MAX_TEXT_FIELD_BYTES each; no repeated field. A declared
 *   Content-Length above the limit is refused before a single byte is read.
 * - The browser's reported file type is ignored. Directory parts of the file name are removed by
 *   the parser (busboy preservePath: false).
 * - Client mistakes raise UploadRejectedError (400, 413 or 415) with a fixed message for users.
 *   An interrupted upload (the client went away) is a 400 as well.
 * - The caller MUST call cleanup() when done (in a finally block); it deletes the temporary
 *   folder and never throws. On a failure inside this module the folder is deleted already.
 * - Nothing is logged except a fixed warning when a temporary folder cannot be deleted
 *   (without its path, which contains the Windows user name).
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import busboy from 'busboy';
import type { Request } from 'express';
import { logger } from '../../common/logger.js';
import { SIGNATURE_BYTES } from '../../storage/audio-format.js';

export const AUDIO_FILE_FIELD = 'audioFile';
export const MAX_TEXT_FIELDS = 10;
export const MAX_TEXT_FIELD_BYTES = 1024;
/** Room for boundaries, part headers and the text fields around the file. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
export const TEMP_DIRECTORY_PREFIX = 'aicip-upload-';
const RECEIVED_FILE_NAME = 'recording.upload';

const MULTIPART_FORM_DATA = /^multipart\/form-data\s*;/i;
const DECIMAL = /^[0-9]{1,16}$/;

export const NOT_MULTIPART_MESSAGE = 'Send the recording as a file upload (multipart/form-data).';
export const MALFORMED_UPLOAD_MESSAGE = 'The upload could not be read. Please try again.';
export const UNEXPECTED_PART_MESSAGE = 'The upload contains unexpected or repeated fields.';

export const fileTooLargeMessage = (maxFileBytes: number): string =>
  `The audio file is larger than ${String(Math.floor(maxFileBytes / (1024 * 1024)))} MB.`;

export interface ReceivedFile {
  readonly path: string;
  /** The name sent by the browser, without directories. Not validated yet. */
  readonly originalFilename: string;
  readonly sizeBytes: number;
  /** Lower-case hexadecimal SHA-256 of the received bytes. */
  readonly sha256: string;
  /** The first SIGNATURE_BYTES bytes (fewer for a shorter file). */
  readonly head: Buffer;
}

export interface ReceivedUpload {
  readonly fields: Readonly<Record<string, string>>;
  readonly file: ReceivedFile | null;
  /** Deletes the temporary folder. Safe to call more than once; never throws. */
  cleanup(): Promise<void>;
}

export interface ReceiveUploadOptions {
  readonly maxFileBytes: number;
  /** Folder in which the private temporary folder is created (default: the OS temp folder). */
  readonly tempRoot?: string;
}

export type UploadRejectionStatus = 400 | 413 | 415;

/** A client mistake in the upload itself. Its message is shown to users. */
export class UploadRejectedError extends Error {
  readonly statusCode: UploadRejectionStatus;
  readonly code: string;

  constructor(statusCode: UploadRejectionStatus, code: string, message: string) {
    super(message);
    this.name = 'UploadRejectedError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const malformed = (): UploadRejectedError => new UploadRejectedError(400, 'BAD_REQUEST', MALFORMED_UPLOAD_MESSAGE);
const unexpectedPart = (): UploadRejectedError => new UploadRejectedError(400, 'BAD_REQUEST', UNEXPECTED_PART_MESSAGE);
const tooLarge = (maxFileBytes: number): UploadRejectedError =>
  new UploadRejectedError(413, 'PAYLOAD_TOO_LARGE', fileTooLargeMessage(maxFileBytes));

const declaredContentLength = (req: Request): number | undefined => {
  const value = req.headers['content-length'];
  return typeof value === 'string' && DECIMAL.test(value) ? Number(value) : undefined;
};

/** Copies the file part to `path`, computing its size, SHA-256 and first bytes on the way. */
async function receiveFile(source: Readable, path: string, originalFilename: string): Promise<ReceivedFile> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const headParts: Buffer[] = [];
  let headLength = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      sizeBytes += chunk.length;
      if (headLength < SIGNATURE_BYTES) {
        const part = Buffer.from(chunk.subarray(0, SIGNATURE_BYTES - headLength));
        headParts.push(part);
        headLength += part.length;
      }
      callback(null, chunk);
    },
  });
  await pipeline(source, meter, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
  return { path, originalFilename, sizeBytes, sha256: hash.digest('hex'), head: Buffer.concat(headParts) };
}

function parseMultipart(
  req: Request,
  directory: string,
  maxFileBytes: number,
): Promise<{ fields: Record<string, string>; file: ReceivedFile | null }> {
  return new Promise((resolve, reject) => {
    let parser: busboy.Busboy;
    try {
      parser = busboy({
        headers: req.headers,
        defParamCharset: 'utf8',
        limits: {
          files: 1,
          // busboy reports 'limit' when a file REACHES this size, so a file of exactly
          // maxFileBytes is allowed and 'limit' means "larger than maxFileBytes".
          fileSize: maxFileBytes + 1,
          fields: MAX_TEXT_FIELDS,
          fieldSize: MAX_TEXT_FIELD_BYTES,
          fieldNameSize: 64,
          parts: MAX_TEXT_FIELDS + 1,
          headerPairs: 20,
        },
      });
    } catch {
      // For example a multipart content type without a boundary.
      reject(malformed());
      return;
    }

    // No prototype: a field named "__proto__" or "constructor" is stored as plain data.
    const fields = Object.create(null) as Record<string, string>;
    let fileTask: Promise<ReceivedFile> | undefined;
    let fileStream: Readable | undefined;
    let finished = false;

    /** Stops reading, waits until the file copy has stopped, then rejects with `error`. */
    const fail = (error: UploadRejectedError): void => {
      if (finished) {
        return;
      }
      finished = true;
      req.unpipe(parser);
      parser.removeAllListeners();
      parser.on('error', () => undefined);
      // Destroy WITH an error: a file stream destroyed without one closes, but the copy pipeline
      // then never finishes and its file is never closed (verified with busboy 1.6.0, Node 24).
      fileStream?.destroy(new Error('The upload was stopped.'));
      const copyStopped = fileTask === undefined ? Promise.resolve() : fileTask.then(() => undefined, () => undefined);
      void copyStopped.then(() => {
        reject(error);
      });
    };

    parser.on('file', (name, stream, info) => {
      if (finished) {
        stream.resume();
        return;
      }
      if (name !== AUDIO_FILE_FIELD || fileTask !== undefined) {
        stream.resume();
        fail(unexpectedPart());
        return;
      }
      fileStream = stream;
      stream.on('limit', () => {
        fail(tooLarge(maxFileBytes));
      });
      const filename = typeof info.filename === 'string' ? info.filename : '';
      fileTask = receiveFile(stream, join(directory, RECEIVED_FILE_NAME), filename);
      // Observed in 'close' or fail(); this only prevents an unhandled-rejection warning.
      fileTask.catch(() => undefined);
    });

    parser.on('field', (name, value, info) => {
      if (finished) {
        return;
      }
      if (info.nameTruncated || info.valueTruncated || name === AUDIO_FILE_FIELD || Object.hasOwn(fields, name)) {
        fail(unexpectedPart());
        return;
      }
      fields[name] = value;
    });

    parser.on('filesLimit', () => {
      fail(unexpectedPart());
    });
    parser.on('fieldsLimit', () => {
      fail(unexpectedPart());
    });
    parser.on('partsLimit', () => {
      fail(unexpectedPart());
    });
    parser.on('error', () => {
      fail(malformed());
    });
    parser.on('close', () => {
      if (finished) {
        return;
      }
      if (fileTask === undefined) {
        finished = true;
        resolve({ fields, file: null });
        return;
      }
      fileTask.then(
        (file) => {
          if (finished) {
            return;
          }
          finished = true;
          resolve({ fields, file });
        },
        () => {
          fail(malformed());
        },
      );
    });

    req.on('error', () => {
      fail(malformed());
    });
    req.on('close', () => {
      if (!req.complete) {
        fail(malformed());
      }
    });
    req.pipe(parser);
  });
}

/**
 * Receives the upload of `req` into a new private temporary folder.
 * See the module comment for limits, errors and the cleanup() duty.
 */
export async function receiveRecordingUpload(req: Request, options: ReceiveUploadOptions): Promise<ReceivedUpload> {
  const contentType = req.headers['content-type'];
  if (typeof contentType !== 'string' || !MULTIPART_FORM_DATA.test(contentType)) {
    throw new UploadRejectedError(415, 'UNSUPPORTED_MEDIA_TYPE', NOT_MULTIPART_MESSAGE);
  }
  const declaredLength = declaredContentLength(req);
  if (declaredLength !== undefined && declaredLength > options.maxFileBytes + MULTIPART_OVERHEAD_BYTES) {
    throw tooLarge(options.maxFileBytes);
  }

  const directory = await mkdtemp(join(options.tempRoot ?? tmpdir(), TEMP_DIRECTORY_PREFIX));
  let removed = false;
  const cleanup = async (): Promise<void> => {
    if (removed) {
      return;
    }
    removed = true;
    try {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      logger.warn({ reason: 'temp_upload_cleanup_failed' }, 'A temporary upload folder could not be deleted');
    }
  };

  try {
    const { fields, file } = await parseMultipart(req, directory, options.maxFileBytes);
    return { fields, file, cleanup };
  } catch (error: unknown) {
    await cleanup();
    throw error;
  }
}
