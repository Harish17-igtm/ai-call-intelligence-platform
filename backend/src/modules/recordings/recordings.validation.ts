/**
 * Validation of a recording upload (Day 3, C10): the text fields, the file name and the file.
 *
 * Text fields (SRS section 3, step 2; database limits from migration 006):
 * - recordingDate: required, YYYY-MM-DD, a real calendar date, from 2000-01-01 up to today in
 *   India (Asia/Kolkata). The call date cannot be in the future.
 * - categoryId, productServiceId: required positive whole numbers. Whether they are ACTIVE and
 *   belong to the user's organization is checked in the database (recordings.service.ts).
 * - customerReference (max 150) and callOutcome (max 100, free text: owner decision D3-5):
 *   optional; trimmed; an empty value is stored as nothing.
 * - consentAccepted: must be exactly "true" (SRS section 18; owner decision D3-3).
 * Unknown fields are refused. Text must be well-formed and free of control characters.
 *
 * File: a name of 1..255 characters without control characters, a supported extension
 * (MP3, WAV, M4A, AAC), not empty, and first bytes that match the extension. The browser's
 * reported type is never used; the stored type comes from AUDIO_MIME_TYPES.
 */
import { z } from 'zod';
import {
  type AudioExtension,
  AUDIO_MIME_TYPES,
  extensionOf,
  matchesAudioSignature,
} from '../../storage/audio-format.js';

export const RECORDING_TIME_ZONE = 'Asia/Kolkata';
export const EARLIEST_RECORDING_DATE = '2000-01-01';
export const CUSTOMER_REFERENCE_MAX_LENGTH = 150;
export const CALL_OUTCOME_MAX_LENGTH = 100;
export const ORIGINAL_FILENAME_MAX_LENGTH = 255;

/** Version of the consent sentence shown on the upload page (owner decision D3-3). */
export const CONSENT_VERSION = 'v1';

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const LOOKUP_ID = /^[1-9][0-9]{0,17}$/;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

const isCleanText = (value: string): boolean => value.isWellFormed() && !CONTROL_CHARACTER.test(value);

const isCalendarDate = (value: string): boolean => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(isCleanText)
    .optional()
    .transform((value) => (value === undefined || value === '' ? null : value));

export const recordingFieldsSchema = z.strictObject({
  recordingDate: z.string().regex(ISO_DATE).refine(isCalendarDate),
  categoryId: z.string().regex(LOOKUP_ID),
  productServiceId: z.string().regex(LOOKUP_ID),
  customerReference: optionalText(CUSTOMER_REFERENCE_MAX_LENGTH),
  callOutcome: optionalText(CALL_OUTCOME_MAX_LENGTH),
  consentAccepted: z.literal('true'),
});

export interface RecordingFields {
  readonly recordingDate: string;
  readonly categoryId: string;
  readonly productServiceId: string;
  readonly customerReference: string | null;
  readonly callOutcome: string | null;
}

export type FieldsProblem = 'consent_missing' | 'invalid_fields' | 'future_date';

export type FieldsCheck =
  | { readonly ok: true; readonly value: RecordingFields }
  | { readonly ok: false; readonly problem: FieldsProblem };

/** Today's calendar date (YYYY-MM-DD) in `timeZone`. */
export function calendarDateIn(timeZone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function checkRecordingFields(raw: Readonly<Record<string, string>>, now: Date): FieldsCheck {
  if (raw['consentAccepted'] !== 'true') {
    return { ok: false, problem: 'consent_missing' };
  }
  const parsed = recordingFieldsSchema.safeParse({ ...raw });
  if (!parsed.success) {
    return { ok: false, problem: 'invalid_fields' };
  }
  const { recordingDate, categoryId, productServiceId, customerReference, callOutcome } = parsed.data;
  if (recordingDate < EARLIEST_RECORDING_DATE) {
    return { ok: false, problem: 'invalid_fields' };
  }
  if (recordingDate > calendarDateIn(RECORDING_TIME_ZONE, now)) {
    return { ok: false, problem: 'future_date' };
  }
  return { ok: true, value: { recordingDate, categoryId, productServiceId, customerReference, callOutcome } };
}

/** What the file check needs to know about a received file. */
export interface FileToCheck {
  readonly path: string;
  readonly originalFilename: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly head: Uint8Array;
}

export interface CheckedRecordingFile {
  readonly path: string;
  readonly originalFilename: string;
  readonly extension: AudioExtension;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export type FileProblem = 'file_missing' | 'invalid_filename' | 'unsupported_format' | 'empty_file' | 'signature_mismatch';

export type FileCheck =
  | { readonly ok: true; readonly value: CheckedRecordingFile }
  | { readonly ok: false; readonly problem: FileProblem };

export function checkRecordingFile(file: FileToCheck | null): FileCheck {
  if (file === null) {
    return { ok: false, problem: 'file_missing' };
  }
  const originalFilename = file.originalFilename.trim();
  if (
    originalFilename.length === 0 ||
    originalFilename.length > ORIGINAL_FILENAME_MAX_LENGTH ||
    !isCleanText(originalFilename)
  ) {
    return { ok: false, problem: 'invalid_filename' };
  }
  const extension = extensionOf(originalFilename);
  if (extension === null) {
    return { ok: false, problem: 'unsupported_format' };
  }
  if (file.sizeBytes <= 0) {
    return { ok: false, problem: 'empty_file' };
  }
  if (!matchesAudioSignature(extension, file.head)) {
    return { ok: false, problem: 'signature_mismatch' };
  }
  return {
    ok: true,
    value: {
      path: file.path,
      originalFilename,
      extension,
      mimeType: AUDIO_MIME_TYPES[extension],
      sizeBytes: file.sizeBytes,
      sha256: file.sha256,
    },
  };
}
