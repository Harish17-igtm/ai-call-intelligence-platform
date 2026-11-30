/**
 * Unit tests for src/storage/audio-duration.ts. The audio files are synthetic byte sequences built in memory (valid container
 * structure, silent payload); a few are written to a temporary folder to exercise the file reader. No database, network or .env.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MAX_PLAUSIBLE_DURATION_SECONDS, adtsDuration, audioDurationOf, memorySource, mp3Duration, mp4Duration, normalizeDuration,
  readAudioDurationSeconds, wavDuration,
} from '../../src/storage/audio-duration.js';

const text = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const le16 = (n: number): number[] => [n & 255, (n >> 8) & 255];
const le32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const be32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const bytes = (...parts: (number[] | Uint8Array)[]): Uint8Array => Uint8Array.from(parts.flatMap((p) => [...p]));
const zeros = (n: number): number[] => new Array<number>(n).fill(0);
const near = (value: number | null, expected: number, digits = 3): void => expect(value).toBeCloseTo(expected, digits);

function wav(dataSize: number, realBytes = dataSize, byteRate = 16000): Uint8Array {
  return bytes(text('RIFF'), le32(36 + dataSize), text('WAVE'), text('fmt '), le32(16), le16(1), le16(1), le32(8000), le32(byteRate), le16(2), le16(16),
    text('data'), le32(dataSize), zeros(realBytes));
}
const box = (type: string, body: number[]): number[] => [...be32(8 + body.length), ...text(type), ...body];
const mvhd0 = (timescale: number, duration: number): number[] => box('mvhd', [0, 0, 0, 0, ...be32(0), ...be32(0), ...be32(timescale), ...be32(duration), ...zeros(80)]);
const mvhd1 = (timescale: number, duration: number): number[] => box('mvhd', [1, 0, 0, 0, ...zeros(16), ...be32(timescale), ...be32(Math.floor(duration / 2 ** 32)), ...be32(duration >>> 0), ...zeros(80)]);
const m4a = (mvhd: number[]): Uint8Array => bytes(box('ftyp', [...text('M4A '), ...zeros(4)]), box('mdat', zeros(50_000)), box('moov', mvhd));

function mp3Frames(count: number, header: number[], frameLength: number): number[] {
  const frame = [...header, ...zeros(frameLength - 4)];
  return Array.from({ length: count }, () => frame).flat();
}
const MP3_MPEG1_128K_44100 = [0xff, 0xfb, 0x90, 0x00]; // frame length floor(144*128000/44100) = 417, 1152 samples
const MP3_MPEG2_64K_22050 = [0xff, 0xf3, 0x80, 0x00]; // frame length floor(72*64000/22050) = 208, 576 samples
function adtsFrames(count: number, length = 100): number[] {
  const frame = [0xff, 0xf1, 0x50, (length >> 11) & 3, (length >> 3) & 255, ((length & 7) << 5) | 0x1f, 0xfc, ...zeros(length - 7)]; // 44100 Hz
  return Array.from({ length: count }, () => frame).flat();
}

describe('WAV', () => {
  it('data size / byte rate', async () => near(await wavDuration(memorySource(wav(32_000))), 2));
  it('a streamed file whose data size is larger than the file is cut to the bytes that exist', async () => near(await wavDuration(memorySource(wav(0xffffffff, 16_000))), 1));
  it.each([['no data chunk', bytes(text('RIFF'), le32(4), text('WAVE'))], ['a zero byte rate', wav(100, 100, 0)], ['not a WAV', bytes(text('hello world, not audio'))], ['an empty data chunk', wav(0)]])('is unknown for %s', async (_l, file) => {
    expect(await audioDurationOf(memorySource(file), 'wav')).toBeNull();
  });
});

describe('M4A', () => {
  it('reads mvhd version 0 even when moov is at the end of the file', async () => near(await mp4Duration(memorySource(m4a(mvhd0(1000, 125_500)))), 125.5));
  it('reads mvhd version 1 (64-bit duration)', async () => near(await mp4Duration(memorySource(m4a(mvhd1(44100, 44100 * 90)))), 90));
  it.each([['no moov box', bytes(box('ftyp', [...text('M4A '), ...zeros(4)]), box('mdat', zeros(100)))], ['no mvhd inside moov', m4a(box('free', zeros(16)))], ['a zero timescale', m4a(mvhd0(0, 5000))], ['a box that claims more bytes than the file has', bytes(be32(5000), text('moov'), zeros(20))]])('is unknown for %s', async (_l, file) => {
    expect(await audioDurationOf(memorySource(file), 'm4a')).toBeNull();
  });
});

describe('MP3', () => {
  it('sums every MPEG-1 Layer III frame', async () => near(await mp3Duration(memorySource(bytes(mp3Frames(100, MP3_MPEG1_128K_44100, 417)))), (100 * 1152) / 44100));
  it('uses 576 samples per frame for MPEG-2', async () => near(await mp3Duration(memorySource(bytes(mp3Frames(100, MP3_MPEG2_64K_22050, 208)))), (100 * 576) / 22050));
  it('skips an ID3v2 tag and stops cleanly at trailing bytes (an ID3v1 tag)', async () => {
    const tag = [...text('ID3'), 3, 0, 0, 0, 0, 0, 20, ...zeros(20)]; // synchsafe size 20
    const file = bytes(tag, mp3Frames(40, MP3_MPEG1_128K_44100, 417), text('TAG'), zeros(125));
    near(await mp3Duration(memorySource(file)), (40 * 1152) / 44100);
  });
  it.each([['one frame only', bytes(mp3Frames(1, MP3_MPEG1_128K_44100, 417))], ['random bytes', bytes(text('this is definitely not an mp3 file at all'))], ['a free-format bitrate (index 0)', bytes(mp3Frames(5, [0xff, 0xfb, 0x00, 0x00], 417))]])('is unknown for %s', async (_l, file) => {
    expect(await audioDurationOf(memorySource(file), 'mp3')).toBeNull();
  });
});

describe('AAC (ADTS)', () => {
  it('sums 1024 samples per frame', async () => near(await adtsDuration(memorySource(bytes(adtsFrames(50)))), (50 * 1024) / 44100));
  it.each([['one frame only', bytes(adtsFrames(1))], ['random bytes', bytes(text('not aac at all, just text'))], ['an ADIF stream', bytes(text('ADIF'), zeros(40))]])('is unknown for %s', async (_l, file) => {
    expect(await audioDurationOf(memorySource(file), 'aac')).toBeNull();
  });
});

describe('normalizeDuration and never throwing', () => {
  it.each([[null, null], [Number.NaN, null], [Infinity, null], [0, null], [-3, null], [0.0004, null], [1.23456, 1.235], [MAX_PLAUSIBLE_DURATION_SECONDS, MAX_PLAUSIBLE_DURATION_SECONDS], [MAX_PLAUSIBLE_DURATION_SECONDS + 1, null]])('%s -> %s', (input, expected) => {
    expect(normalizeDuration(input)).toBe(expected);
  });
  it('a reader that fails gives null instead of an error', async () => {
    const failing = { size: 100, read: async () => { throw new Error('fake read failure'); } };
    expect(await audioDurationOf(failing, 'wav')).toBeNull();
  });
});

describe('reading a real file', () => {
  let dir = '';
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'fake-audio-')); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it.each([
    ['wav', () => wav(48_000), 3],
    ['m4a', () => m4a(mvhd0(600, 3_000)), 5],
    ['mp3', () => bytes(mp3Frames(200, MP3_MPEG1_128K_44100, 417)), (200 * 1152) / 44100],
    ['aac', () => bytes(adtsFrames(300)), (300 * 1024) / 44100],
  ] as const)('measures a %s file from disk', async (extension, make, expected) => {
    const path = join(dir, `sample.${extension}`);
    await writeFile(path, make());
    near(await readAudioDurationSeconds(path, extension), expected);
  });

  it('a large MP3 (hundreds of thousands of frames would stream through the window, not load into memory): 5000 frames', async () => {
    const path = join(dir, 'long.mp3');
    await writeFile(path, bytes(mp3Frames(5000, MP3_MPEG1_128K_44100, 417)));
    near(await readAudioDurationSeconds(path, 'mp3'), (5000 * 1152) / 44100);
  });

  it('a missing file or the wrong extension gives null', async () => {
    expect(await readAudioDurationSeconds(join(dir, 'missing.wav'), 'wav')).toBeNull();
    const path = join(dir, 'wrong.wav');
    await writeFile(path, bytes(mp3Frames(10, MP3_MPEG1_128K_44100, 417)));
    expect(await readAudioDurationSeconds(path, 'wav')).toBeNull();
  });
});
