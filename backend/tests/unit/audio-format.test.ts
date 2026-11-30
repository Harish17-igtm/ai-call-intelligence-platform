/**
 * Unit tests for src/storage/audio-format.ts (Day 3, C9/C10; Y6 synthetic audio).
 * Only synthetic, in-memory audio is used. No network, database or .env access.
 */
import { describe, expect, it } from 'vitest';
import {
  AUDIO_EXTENSIONS,
  AUDIO_MIME_TYPES,
  MAX_RECORDING_BYTES,
  SIGNATURE_BYTES,
  detectAudioFormat,
  extensionOf,
  isAudioExtension,
  matchesAudioSignature,
} from '../../src/storage/audio-format.js';
import { pngBytes, syntheticAac, syntheticM4a, syntheticMp3, syntheticWav, textBytes } from '../helpers/synthetic-audio.js';

const head = (bytes: Buffer): Buffer => bytes.subarray(0, SIGNATURE_BYTES);

describe('supported formats and limits', () => {
  it('supports exactly MP3, WAV, M4A and AAC with server-chosen content types', () => {
    expect([...AUDIO_EXTENSIONS]).toEqual(['mp3', 'wav', 'm4a', 'aac']);
    expect(AUDIO_MIME_TYPES).toEqual({ mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac' });
    for (const mime of Object.values(AUDIO_MIME_TYPES)) {
      // The database CHECK constraint (migration 006).
      expect(mime).toMatch(/^audio\/[a-z0-9.+-]+$/);
    }
  });

  it('limits recordings to 100 MiB (owner decision D3-1)', () => {
    expect(MAX_RECORDING_BYTES).toBe(104_857_600);
  });

  it('isAudioExtension accepts only the four lower-case extensions', () => {
    expect(AUDIO_EXTENSIONS.every((extension) => isAudioExtension(extension))).toBe(true);
    for (const value of ['MP3', 'flac', 'ogg', 'mp4', '', 'wav ', null, 3]) {
      expect(isAudioExtension(value)).toBe(false);
    }
  });
});

describe('extensionOf', () => {
  it.each([
    ['call.mp3', 'mp3'],
    ['CALL.WAV', 'wav'],
    ['customer call 25-11.M4a', 'm4a'],
    ['a.b.aac', 'aac'],
  ])('%s -> %s', (name, expected) => {
    expect(extensionOf(name)).toBe(expected);
  });

  it.each(['call.mp3.exe', 'call.flac', 'call', '.mp3', 'call.', 'call.mp3 ', 'mp3'])('%s has no supported extension', (name) => {
    expect(extensionOf(name)).toBeNull();
  });
});

describe('detectAudioFormat and matchesAudioSignature (synthetic files)', () => {
  it.each([
    ['WAV', syntheticWav(), 'wav'],
    ['MP3 with an ID3 tag', syntheticMp3({ id3: true }), 'mp3'],
    ['MP3 starting with a frame', syntheticMp3(), 'mp3'],
    ['M4A', syntheticM4a(), 'm4a'],
    ['AAC (ADTS)', syntheticAac(), 'aac'],
  ] as const)('recognizes %s', (_label, bytes, expected) => {
    expect(detectAudioFormat(head(bytes))).toBe(expected);
    expect(matchesAudioSignature(expected, head(bytes))).toBe(true);
  });

  it('refuses a file whose content does not match its extension', () => {
    expect(matchesAudioSignature('mp3', head(syntheticWav()))).toBe(false);
    expect(matchesAudioSignature('wav', head(syntheticMp3()))).toBe(false);
    expect(matchesAudioSignature('aac', head(syntheticMp3()))).toBe(false);
    expect(matchesAudioSignature('m4a', head(syntheticAac()))).toBe(false);
  });

  it.each([
    ['a text file', textBytes()],
    ['a PNG image', pngBytes()],
    ['an empty file', Buffer.alloc(0)],
    ['two bytes', Buffer.from([0xff, 0xfb])],
    ['zeros', Buffer.alloc(64)],
  ])('recognizes nothing in %s', (_label, bytes) => {
    expect(detectAudioFormat(head(bytes))).toBeNull();
    for (const extension of AUDIO_EXTENSIONS) {
      expect(matchesAudioSignature(extension, head(bytes))).toBe(false);
    }
  });

  it('rejects invalid MPEG and ID3 headers', () => {
    // Bitrate index 15 is invalid.
    expect(detectAudioFormat(Buffer.from([0xff, 0xfb, 0xf0, 0x64]))).toBeNull();
    // Sample-rate index 3 is reserved.
    expect(detectAudioFormat(Buffer.from([0xff, 0xfb, 0x9c, 0x64]))).toBeNull();
    // MPEG version "01" is reserved.
    expect(detectAudioFormat(Buffer.from([0xff, 0xeb, 0x90, 0x64]))).toBeNull();
    // ID3 version 5 does not exist.
    expect(detectAudioFormat(Buffer.from([0x49, 0x44, 0x33, 0x05, 0x00, 0x00]))).toBeNull();
  });

  it('rejects an MP4 file with an unknown brand as M4A', () => {
    const video = syntheticM4a();
    video.write('qt  ', 8, 'ascii');
    expect(detectAudioFormat(head(video))).toBeNull();
  });
});
