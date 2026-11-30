/**
 * Supported audio formats and the server-side format check (Day 3, C9/C10).
 *
 * SRS section 3, step 2: MP3, WAV, M4A and AAC. The type a browser reports is never trusted:
 * the server decides the format from the file name's extension AND the first bytes of the file
 * (its signature), and sets the stored content type itself from AUDIO_MIME_TYPES.
 *
 * Signatures checked (the start of the file only):
 * - WAV: "RIFF" at byte 0 and "WAVE" at byte 8.
 * - M4A: "ftyp" at byte 4 followed by a known audio/MP4 brand.
 * - MP3: an ID3v2 tag ("ID3", version 2-4), or an MPEG audio Layer III frame header.
 * - AAC: an ADIF header ("ADIF"), or an ADTS frame header (12-bit sync, layer 00).
 *
 * Known limits (deeper checks belong to audio validation in the processing stage, SRS step 3):
 * an MP3 must start with an ID3 tag or a frame (no leading padding); an AAC file that starts
 * with an ID3 tag is reported as MP3 and therefore refused as .aac; an MP4 video file with a
 * generic brand (isom, mp42) passes the M4A signature check. Duration and readability are not
 * checked here.
 */

export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac'] as const;
export type AudioExtension = (typeof AUDIO_EXTENSIONS)[number];

/** The content type stored for each format, chosen by the server. */
export const AUDIO_MIME_TYPES: Readonly<Record<AudioExtension, string>> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
};

/** Largest accepted recording: 100 MiB (owner decision D3-1). */
export const MAX_RECORDING_BYTES = 100 * 1024 * 1024;

/** Number of leading bytes the format check needs. */
export const SIGNATURE_BYTES = 16;

const AUDIO_EXTENSION_SET: ReadonlySet<string> = new Set(AUDIO_EXTENSIONS);

/** MP4 brands accepted for .m4a files. */
const M4A_BRANDS: ReadonlySet<string> = new Set([
  'M4A ',
  'M4B ',
  'mp41',
  'mp42',
  'isom',
  'iso2',
  'iso4',
  'iso5',
  'iso6',
  'MSNV',
  'dash',
]);

export function isAudioExtension(value: unknown): value is AudioExtension {
  return typeof value === 'string' && AUDIO_EXTENSION_SET.has(value);
}

/**
 * The supported extension of a file name (case-insensitive), or null. Only the LAST part after
 * a dot counts, so "call.mp3.exe" has the extension "exe" and is refused, and a name without a
 * dot, or ending with one, has none.
 */
export function extensionOf(filename: string): AudioExtension | null {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) {
    return null;
  }
  const extension = filename.slice(dot + 1).toLowerCase();
  return isAudioExtension(extension) ? extension : null;
}

const hasAscii = (bytes: Uint8Array, offset: number, text: string): boolean => {
  if (offset + text.length > bytes.length) {
    return false;
  }
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) {
      return false;
    }
  }
  return true;
};

const asciiAt = (bytes: Uint8Array, offset: number, length: number): string | null => {
  if (offset + length > bytes.length) {
    return null;
  }
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
};

const isWav = (head: Uint8Array): boolean => hasAscii(head, 0, 'RIFF') && hasAscii(head, 8, 'WAVE');

const isM4a = (head: Uint8Array): boolean => {
  const brand = asciiAt(head, 8, 4);
  return hasAscii(head, 4, 'ftyp') && brand !== null && M4A_BRANDS.has(brand);
};

/** An MPEG audio frame header for Layer III with a valid version, bitrate and sample rate. */
const isMpegLayer3Frame = (head: Uint8Array): boolean => {
  const [b0, b1, b2] = head;
  if (b0 === undefined || b1 === undefined || b2 === undefined) {
    return false;
  }
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) {
    return false;
  }
  const version = (b1 >> 3) & 0x03;
  const layer = (b1 >> 1) & 0x03;
  const bitrateIndex = b2 >> 4;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  return version !== 0x01 && layer === 0x01 && bitrateIndex !== 0x00 && bitrateIndex !== 0x0f && sampleRateIndex !== 0x03;
};

const isMp3 = (head: Uint8Array): boolean => {
  if (hasAscii(head, 0, 'ID3')) {
    const majorVersion = head[3];
    return majorVersion !== undefined && majorVersion >= 2 && majorVersion <= 4;
  }
  return isMpegLayer3Frame(head);
};

/** ADIF header, or an ADTS frame header: sync 0xFFF, layer 00 and a valid sampling index. */
const isAac = (head: Uint8Array): boolean => {
  if (hasAscii(head, 0, 'ADIF')) {
    return true;
  }
  const [b0, b1, b2] = head;
  if (b0 === undefined || b1 === undefined || b2 === undefined) {
    return false;
  }
  if (b0 !== 0xff || (b1 & 0xf6) !== 0xf0) {
    return false;
  }
  const samplingIndex = (b2 >> 2) & 0x0f;
  return samplingIndex <= 12;
};

/** The audio format recognized from the first bytes of a file, or null. */
export function detectAudioFormat(head: Uint8Array): AudioExtension | null {
  if (isWav(head)) {
    return 'wav';
  }
  if (isM4a(head)) {
    return 'm4a';
  }
  if (isMp3(head)) {
    return 'mp3';
  }
  if (isAac(head)) {
    return 'aac';
  }
  return null;
}

/** True when the file's first bytes match the format its extension claims. */
export function matchesAudioSignature(extension: AudioExtension, head: Uint8Array): boolean {
  return detectAudioFormat(head) === extension;
}
