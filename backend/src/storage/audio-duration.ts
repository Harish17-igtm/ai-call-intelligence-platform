/**
 * Duration of an uploaded recording, in seconds (3 decimals), read from the file itself. No dependency: only the container structure
 * of the four accepted formats is read (WAV, M4A/MP4, MP3, ADTS AAC), never the sound.
 *
 * - WAV: the data chunk size divided by the byte rate of the "fmt " chunk (a data size larger than the file, as written by streaming
 *   recorders, is cut to the bytes that exist).
 * - M4A: the movie header ("mvhd" inside "moov"): duration / timescale. Only box headers are read, so a "moov" at the end of a
 *   large file costs a few small reads.
 * - MP3: every MPEG Layer III frame is walked (ID3v2 tag skipped): the sum of samples per frame / sample rate. This is exact for
 *   constant and variable bit rates. Needs at least two valid frames.
 * - AAC: every ADTS frame is walked: 1024 samples per raw data block / sample rate. ADIF streams are not measured.
 *
 * The result is a MEASUREMENT of the file and is never trusted for security. Anything unreadable, inconsistent, zero or longer than
 * 100 hours gives null ("duration unknown"); this function never throws and an unknown duration never blocks an upload.
 */
import { open } from 'node:fs/promises';
import type { AudioExtension } from './audio-format.js';

export const MAX_PLAUSIBLE_DURATION_SECONDS = 100 * 3600;
const WINDOW_BYTES = 64 * 1024;

/** Random access to a file through a small read window (headers are tiny, files are large). */
export interface ByteSource {
  readonly size: number;
  /** Up to `length` bytes at `offset` (fewer at the end of the file; empty past it). */
  read(offset: number, length: number): Promise<Uint8Array>;
}

class FileWindow implements ByteSource {
  private start = -1;
  private data: Uint8Array = new Uint8Array(0);
  constructor(private readonly handle: { read: (buffer: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesRead: number }> }, readonly size: number) {}

  async read(offset: number, length: number): Promise<Uint8Array> {
    if (offset < 0 || offset >= this.size || length <= 0) {
      return new Uint8Array(0);
    }
    const end = Math.min(offset + length, this.size);
    if (offset < this.start || end > this.start + this.data.length) {
      const want = Math.min(Math.max(WINDOW_BYTES, length), this.size - offset);
      const buffer = new Uint8Array(want);
      let filled = 0;
      while (filled < want) {
        const { bytesRead } = await this.handle.read(buffer, filled, want - filled, offset + filled);
        if (bytesRead === 0) {
          break;
        }
        filled += bytesRead;
      }
      this.start = offset;
      this.data = buffer.subarray(0, filled);
    }
    return this.data.subarray(offset - this.start, Math.min(end, this.start + this.data.length) - this.start);
  }
}

/** A ByteSource over bytes already in memory (used by the tests). */
export function memorySource(bytes: Uint8Array): ByteSource {
  return { size: bytes.length, read: async (offset, length) => bytes.subarray(Math.max(0, offset), Math.max(0, Math.min(offset + length, bytes.length))) };
}

const u16le = (b: Uint8Array, o: number): number => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
const u32le = (b: Uint8Array, o: number): number => ((b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16) | ((b[o + 3] ?? 0) << 24)) >>> 0;
const u32be = (b: Uint8Array, o: number): number => (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0;
const u64be = (b: Uint8Array, o: number): number => u32be(b, o) * 2 ** 32 + u32be(b, o + 4);
const ascii = (b: Uint8Array, o: number, n: number): string => String.fromCharCode(...b.subarray(o, o + n));

// ---- WAV -------------------------------------------------------------------------------------------------------------------
export async function wavDuration(src: ByteSource): Promise<number | null> {
  const head = await src.read(0, 12);
  if (head.length < 12 || ascii(head, 0, 4) !== 'RIFF' || ascii(head, 8, 4) !== 'WAVE') {
    return null;
  }
  let byteRate = 0;
  let offset = 12;
  for (let chunks = 0; chunks < 64 && offset + 8 <= src.size; chunks += 1) {
    const header = await src.read(offset, 8);
    if (header.length < 8) {
      return null;
    }
    const id = ascii(header, 0, 4);
    const size = u32le(header, 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      const fmt = await src.read(body, 16);
      if (fmt.length < 16) {
        return null;
      }
      byteRate = u32le(fmt, 8);
    } else if (id === 'data') {
      const available = Math.max(0, src.size - body);
      const dataBytes = Math.min(size, available);
      return byteRate > 0 && dataBytes > 0 ? dataBytes / byteRate : null;
    }
    offset = body + size + (size % 2); // chunks are word aligned
  }
  return null;
}

// ---- M4A / MP4 -------------------------------------------------------------------------------------------------------------
async function findBox(src: ByteSource, start: number, end: number, wanted: string): Promise<{ body: number; end: number } | null> {
  let offset = start;
  for (let boxes = 0; boxes < 10_000 && offset + 8 <= end; boxes += 1) {
    const header = await src.read(offset, 16);
    if (header.length < 8) {
      return null;
    }
    let size = u32be(header, 0);
    const type = ascii(header, 4, 4);
    let headerLength = 8;
    if (size === 1) {
      if (header.length < 16) {
        return null;
      }
      size = u64be(header, 8);
      headerLength = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerLength || offset + size > end) {
      return null;
    }
    if (type === wanted) {
      return { body: offset + headerLength, end: offset + size };
    }
    offset += size;
  }
  return null;
}

export async function mp4Duration(src: ByteSource): Promise<number | null> {
  const moov = await findBox(src, 0, src.size, 'moov');
  if (moov === null) {
    return null;
  }
  const mvhd = await findBox(src, moov.body, moov.end, 'mvhd');
  if (mvhd === null) {
    return null;
  }
  const b = await src.read(mvhd.body, 32);
  if (b.length < 20) {
    return null;
  }
  const version = b[0];
  if (version === 0) {
    const timescale = u32be(b, 12);
    const duration = u32be(b, 16);
    return timescale > 0 && duration !== 0xffffffff ? duration / timescale : null;
  }
  if (version === 1 && b.length >= 32) {
    const timescale = u32be(b, 20);
    const duration = u64be(b, 24);
    return timescale > 0 ? duration / timescale : null;
  }
  return null;
}

// ---- MP3 -------------------------------------------------------------------------------------------------------------------
const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MPEG_SAMPLE_RATES: Readonly<Record<number, readonly number[]>> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

export async function mp3Duration(src: ByteSource): Promise<number | null> {
  let offset = 0;
  const first = await src.read(0, 10);
  if (first.length >= 10 && ascii(first, 0, 3) === 'ID3') {
    const tag = ((first[6] ?? 0) & 0x7f) * 2_097_152 + ((first[7] ?? 0) & 0x7f) * 16_384 + ((first[8] ?? 0) & 0x7f) * 128 + ((first[9] ?? 0) & 0x7f);
    offset = 10 + tag + (((first[5] ?? 0) & 0x10) !== 0 ? 10 : 0);
  }
  let seconds = 0;
  let frames = 0;
  while (offset + 4 <= src.size) {
    const h = await src.read(offset, 4);
    if (h.length < 4) {
      break;
    }
    const b1 = h[1] ?? 0; const b2 = h[2] ?? 0;
    const version = (b1 >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5, 1 = reserved
    const layer = (b1 >> 1) & 3; // 1 = Layer III
    const bitrateIndex = b2 >> 4; const rateIndex = (b2 >> 2) & 3; const padding = (b2 >> 1) & 1;
    if ((h[0] ?? 0) !== 0xff || (b1 & 0xe0) !== 0xe0 || version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) {
      break; // end of the audio frames (a trailing tag, padding or damage): measure what was read
    }
    const rates = MPEG_SAMPLE_RATES[version];
    const sampleRate = rates?.[rateIndex];
    const bitrate = (version === 3 ? MPEG1_L3_BITRATES : MPEG2_L3_BITRATES)[bitrateIndex];
    if (sampleRate === undefined || bitrate === undefined) {
      break;
    }
    const samples = version === 3 ? 1152 : 576;
    const length = Math.floor(((version === 3 ? 144 : 72) * bitrate * 1000) / sampleRate) + padding;
    seconds += samples / sampleRate;
    frames += 1;
    offset += length;
  }
  return frames >= 2 ? seconds : null;
}

// ---- AAC (ADTS) ------------------------------------------------------------------------------------------------------------
const ADTS_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

export async function adtsDuration(src: ByteSource): Promise<number | null> {
  let offset = 0;
  const first = await src.read(0, 10);
  if (first.length >= 10 && ascii(first, 0, 3) === 'ID3') {
    offset = 10 + ((first[6] ?? 0) & 0x7f) * 2_097_152 + ((first[7] ?? 0) & 0x7f) * 16_384 + ((first[8] ?? 0) & 0x7f) * 128 + ((first[9] ?? 0) & 0x7f);
  }
  let seconds = 0;
  let frames = 0;
  while (offset + 7 <= src.size) {
    const h = await src.read(offset, 7);
    if (h.length < 7 || (h[0] ?? 0) !== 0xff || ((h[1] ?? 0) & 0xf6) !== 0xf0) {
      break;
    }
    const sampleRate = ADTS_SAMPLE_RATES[((h[2] ?? 0) >> 2) & 15];
    const length = (((h[3] ?? 0) & 3) << 11) | ((h[4] ?? 0) << 3) | ((h[5] ?? 0) >> 5);
    const blocks = ((h[6] ?? 0) & 3) + 1;
    if (sampleRate === undefined || length < 7) {
      break;
    }
    seconds += (1024 * blocks) / sampleRate;
    frames += 1;
    offset += length;
  }
  return frames >= 2 ? seconds : null;
}

// ---- entry points ----------------------------------------------------------------------------------------------------------
const MEASURE: Readonly<Record<AudioExtension, (src: ByteSource) => Promise<number | null>>> = {
  wav: wavDuration, m4a: mp4Duration, mp3: mp3Duration, aac: adtsDuration,
};

/** Seconds with three decimals, or null when the value is not a plausible positive duration. */
export function normalizeDuration(seconds: number | null): number | null {
  if (seconds === null || !Number.isFinite(seconds)) {
    return null;
  }
  const rounded = Math.round(seconds * 1000) / 1000;
  return rounded > 0 && rounded <= MAX_PLAUSIBLE_DURATION_SECONDS ? rounded : null;
}

export async function audioDurationOf(src: ByteSource, extension: AudioExtension): Promise<number | null> {
  try {
    return normalizeDuration(await MEASURE[extension](src));
  } catch {
    return null;
  }
}

/** The duration of the file at `filePath`, or null when it cannot be measured. Never throws. */
export async function readAudioDurationSeconds(filePath: string, extension: AudioExtension): Promise<number | null> {
  let handle;
  try {
    handle = await open(filePath, 'r');
    const { size } = await handle.stat();
    return await audioDurationOf(new FileWindow(handle, size), extension);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
