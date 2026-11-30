/**
 * Unit tests for src/modules/recordings/upload-parser.ts (Day 3, C10; Y6 synthetic audio).
 *
 * A minimal Express app on an ephemeral local port receives real multipart uploads sent by
 * supertest. Temporary folders are created inside a private test folder, which must be empty again
 * after every test. Only synthetic, in-memory audio is used. The logger is a fake (the real one
 * reads the backend settings). No database, RustFS or .env access.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import express, { type Request } from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/common/logger.js', () => ({
  logger: { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() },
}));

import {
  AUDIO_FILE_FIELD,
  MALFORMED_UPLOAD_MESSAGE,
  NOT_MULTIPART_MESSAGE,
  UNEXPECTED_PART_MESSAGE,
  UploadRejectedError,
  fileTooLargeMessage,
  receiveRecordingUpload,
} from '../../src/modules/recordings/upload-parser.js';
import { syntheticWav } from '../helpers/synthetic-audio.js';

let tempRoot = '';
const LIMIT = 64 * 1024;
const WAV = syntheticWav({ seconds: 0.5 });

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'aicip-parser-test-'));
});

afterEach(() => {
  // Every temporary upload folder must be gone after each test.
  expect(readdirSync(tempRoot)).toEqual([]);
});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

/** Receives the upload and answers with what was received (never the file bytes themselves). */
function testApp(maxFileBytes = LIMIT) {
  const app = express();
  app.post('/upload', async (req, res) => {
    try {
      const upload = await receiveRecordingUpload(req, { maxFileBytes, tempRoot });
      const file = upload.file;
      const body = {
        fields: { ...upload.fields },
        file:
          file === null
            ? null
            : {
                originalFilename: file.originalFilename,
                sizeBytes: file.sizeBytes,
                sha256: file.sha256,
                head: file.head.toString('hex'),
                existedBeforeCleanup: existsSync(file.path),
              },
      };
      await upload.cleanup();
      await upload.cleanup(); // a second call is harmless
      res.status(200).json(body);
    } catch (error: unknown) {
      if (error instanceof UploadRejectedError) {
        if (!req.complete) {
          res.set('Connection', 'close');
        }
        res.status(error.statusCode).json({ code: error.code, message: error.message });
        return;
      }
      res.status(500).json({ code: 'UNEXPECTED' });
    }
  });
  return app;
}

describe('a valid upload', () => {
  it('stores the file in a private temporary folder with its size, SHA-256 and first bytes, and keeps the fields', async () => {
    const res = await request(testApp())
      .post('/upload')
      .field('recordingDate', '2026-11-24')
      .field('consentAccepted', 'true')
      .attach(AUDIO_FILE_FIELD, WAV, { filename: 'call.wav', contentType: 'video/mp4' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      fields: { recordingDate: '2026-11-24', consentAccepted: 'true' },
      file: {
        originalFilename: 'call.wav',
        sizeBytes: WAV.length,
        sha256: createHash('sha256').update(WAV).digest('hex'),
        head: WAV.subarray(0, 16).toString('hex'),
        existedBeforeCleanup: true,
      },
    });
  });

  it('accepts fields after the file, and a file exactly at the limit', async () => {
    const exact = Buffer.concat([WAV, Buffer.alloc(LIMIT - WAV.length)]);
    const res = await request(testApp())
      .post('/upload')
      .attach(AUDIO_FILE_FIELD, exact, 'call.wav')
      .field('categoryId', '7');

    expect(res.status).toBe(200);
    expect(res.body.file.sizeBytes).toBe(LIMIT);
    expect(res.body.fields).toEqual({ categoryId: '7' });
  });

  it('removes directory parts from the file name and keeps non-English names', async () => {
    const res = await request(testApp())
      .post('/upload')
      .attach(AUDIO_FILE_FIELD, WAV, { filename: 'folder/sub/அழைப்பு 1.wav' });

    expect(res.status).toBe(200);
    expect(res.body.file.originalFilename).toBe('அழைப்பு 1.wav');
  });

  it('returns no file when only fields are sent', async () => {
    const res = await request(testApp()).post('/upload').field('recordingDate', '2026-11-24');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ fields: { recordingDate: '2026-11-24' }, file: null });
  });

  it('stores a field named __proto__ as plain data', async () => {
    const res = await request(testApp()).post('/upload').field('__proto__', 'x');

    expect(res.status).toBe(200);
    expect(res.body.fields).toEqual({ ['__proto__']: 'x' });
  });
});

describe('refused uploads (the temporary folder is always removed)', () => {
  it('413 for a file larger than the limit', async () => {
    const tooBig = Buffer.concat([WAV, Buffer.alloc(LIMIT)]);
    const res = await request(testApp()).post('/upload').attach(AUDIO_FILE_FIELD, tooBig, 'call.wav');

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ code: 'PAYLOAD_TOO_LARGE', message: fileTooLargeMessage(LIMIT) });
  });

  it('400 for a second file', async () => {
    const res = await request(testApp())
      .post('/upload')
      .attach(AUDIO_FILE_FIELD, WAV, 'one.wav')
      .attach(AUDIO_FILE_FIELD, WAV, 'two.wav');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 'BAD_REQUEST', message: UNEXPECTED_PART_MESSAGE });
  });

  it('400 for a file in another field', async () => {
    const res = await request(testApp()).post('/upload').attach('file', WAV, 'call.wav');

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(UNEXPECTED_PART_MESSAGE);
  });

  it('400 for a repeated text field', async () => {
    const res = await request(testApp()).post('/upload').field('categoryId', '1').field('categoryId', '2');

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(UNEXPECTED_PART_MESSAGE);
  });

  it('400 for a text field that uses the file field name', async () => {
    const res = await request(testApp()).post('/upload').field(AUDIO_FILE_FIELD, 'not a file');

    expect(res.status).toBe(400);
  });

  it('400 for more than 10 text fields', async () => {
    let req = request(testApp()).post('/upload');
    for (let index = 0; index < 11; index += 1) {
      req = req.field(`field${String(index)}`, 'x');
    }
    const res = await req;

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(UNEXPECTED_PART_MESSAGE);
  });

  it('400 for a text field longer than 1 KiB', async () => {
    const res = await request(testApp()).post('/upload').field('customerReference', 'x'.repeat(2_000));

    expect(res.status).toBe(400);
  });

  it('415 for a JSON body', async () => {
    const res = await request(testApp()).post('/upload').send({ audioFile: 'not a file' });

    expect(res.status).toBe(415);
    expect(res.body).toEqual({ code: 'UNSUPPORTED_MEDIA_TYPE', message: NOT_MULTIPART_MESSAGE });
  });
});

describe('checks before any byte is read (no temporary folder is created)', () => {
  const fakeRequest = (headers: Record<string, string>) => ({ headers }) as unknown as Request;

  it('refuses a declared Content-Length above the limit with 413', async () => {
    const failure = await receiveRecordingUpload(
      fakeRequest({ 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(LIMIT + 1_000_000) }),
      { maxFileBytes: LIMIT, tempRoot },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UploadRejectedError);
    expect(failure).toMatchObject({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  it('refuses a request that is not multipart with 415', async () => {
    const failure = await receiveRecordingUpload(fakeRequest({ 'content-type': 'audio/wav' }), {
      maxFileBytes: LIMIT,
      tempRoot,
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ statusCode: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('refuses a multipart request without a boundary with 400', async () => {
    const failure = await receiveRecordingUpload(fakeRequest({ 'content-type': 'multipart/form-data; charset=utf-8' }), {
      maxFileBytes: LIMIT,
      tempRoot,
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ statusCode: 400, message: MALFORMED_UPLOAD_MESSAGE });
  });
});

describe('an interrupted upload', () => {
  it('is refused with 400 and leaves no temporary file when the client goes away', async () => {
    const boundary = 'fake-boundary-y6';
    const stream = new PassThrough();
    const req = Object.assign(stream, {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      complete: false,
    }) as unknown as Request;

    const pending = receiveRecordingUpload(req, { maxFileBytes: LIMIT, tempRoot });
    stream.write(
      `--${boundary}\r\nContent-Disposition: form-data; name="${AUDIO_FILE_FIELD}"; filename="call.wav"\r\n` +
        'Content-Type: audio/wav\r\n\r\n',
    );
    stream.write(WAV.subarray(0, 1_000));
    await new Promise((resolve) => setTimeout(resolve, 20));
    stream.destroy();

    const failure = await pending.catch((error: unknown) => error);
    expect(failure).toMatchObject({ statusCode: 400, message: MALFORMED_UPLOAD_MESSAGE });
  });
});
