/**
 * Synthetic audio for the Day 3 tests (Y6).
 *
 * Every file is generated in memory by the tests themselves: a sine tone or silence with a valid
 * header. Never a customer, employee or any other real recording.
 */

/** A valid PCM WAV file (mono, 16-bit) with a sine tone. Different frequencies give different bytes. */
export function syntheticWav(options: { seconds?: number; sampleRate?: number; frequency?: number } = {}): Buffer {
  const seconds = options.seconds ?? 1;
  const sampleRate = options.sampleRate ?? 8_000;
  const frequency = options.frequency ?? 440;
  const samples = Math.round(seconds * sampleRate);
  const dataBytes = samples * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16); // fmt chunk size
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28); // byte rate
  wav.writeUInt16LE(2, 32); // block align
  wav.writeUInt16LE(16, 34); // bits per sample
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);
  for (let index = 0; index < samples; index += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 8_000);
    wav.writeInt16LE(sample, 44 + index * 2);
  }
  return wav;
}

/** MPEG-1 Layer III frames (128 kbit/s, 44.1 kHz) with silent payloads, optionally after an ID3v2.4 tag. */
export function syntheticMp3(options: { id3?: boolean; frames?: number } = {}): Buffer {
  const frames = options.frames ?? 3;
  const frameLength = 417;
  const frame = Buffer.alloc(frameLength);
  frame.set([0xff, 0xfb, 0x90, 0x64], 0);
  const parts: Buffer[] = [];
  if (options.id3 === true) {
    parts.push(Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
  }
  for (let index = 0; index < frames; index += 1) {
    parts.push(frame);
  }
  return Buffer.concat(parts);
}

/** The start of an M4A file: an "ftyp" box with the "M4A " brand, then a small "free" box. */
export function syntheticM4a(): Buffer {
  const ftyp = Buffer.alloc(28);
  ftyp.writeUInt32BE(28, 0);
  ftyp.write('ftyp', 4, 'ascii');
  ftyp.write('M4A ', 8, 'ascii');
  ftyp.writeUInt32BE(0, 12);
  ftyp.write('M4A mp42isom', 16, 'ascii');
  const free = Buffer.alloc(64);
  free.writeUInt32BE(64, 0);
  free.write('free', 4, 'ascii');
  return Buffer.concat([ftyp, free]);
}

/** ADTS AAC frames (AAC LC, 44.1 kHz, stereo) with silent payloads. */
export function syntheticAac(frames = 3): Buffer {
  const frame = Buffer.alloc(64);
  frame.set([0xff, 0xf1, 0x50, 0x80, 0x08, 0x1f, 0xfc], 0);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

/** The first bytes of a PNG image (not audio). */
export function pngBytes(): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
}

/** Plain text (not audio). */
export function textBytes(): Buffer {
  return Buffer.from('This is a text file, not an audio recording.\n'.repeat(4), 'utf8');
}
