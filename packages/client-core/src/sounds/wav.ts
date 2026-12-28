/** How long a WAV file lasts and how loud it is (RMS of every sample, between 0 and 1). */
export interface WavStats {
  durationMs: number;
  rms: number;
}

const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;

/**
 * Reads a WAV file's own samples to learn how long and how loud it is, where
 * the platform cannot decode audio by itself (the phone). Null when it is not
 * a PCM or float WAV, or holds no sample.
 */
export function wavStats(bytes: Uint8Array): WavStats | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (offset: number, length: number) => {
    let read = '';
    for (let index = offset; index < offset + length && index < bytes.length; index++) read += String.fromCharCode(bytes[index]);
    return read;
  };
  if (bytes.length < 12 || text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE') return null;
  let format: { tag: number; channels: number; sampleRate: number; bits: number } | null = null;
  let data: { start: number; length: number } | null = null;
  for (let offset = 12; offset + 8 <= bytes.length && !data;) {
    const id = text(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      let tag = view.getUint16(body, true);
      // The extensible header names the real format in the first two bytes of its sub-format.
      if (tag === EXTENSIBLE && size >= 26 && body + 26 <= bytes.length) tag = view.getUint16(body + 24, true);
      format = { tag, channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === 'data') {
      data = { start: body, length: Math.min(size, bytes.length - body) };
    }
    offset = body + size + (size % 2);
  }
  if (!format || !data || format.channels < 1 || format.sampleRate < 1) return null;
  const { tag, channels, sampleRate, bits } = format;
  const width = bits / 8;
  const read = tag === PCM && bits === 8 ? (at: number) => (view.getUint8(at) - 128) / 128
    : tag === PCM && bits === 16 ? (at: number) => view.getInt16(at, true) / 0x8000
      : tag === PCM && bits === 24 ? (at: number) => ((view.getUint8(at + 2) << 24 | view.getUint8(at + 1) << 16 | view.getUint8(at) << 8) >> 8) / 0x800000
        : tag === PCM && bits === 32 ? (at: number) => view.getInt32(at, true) / 0x80000000
          : tag === FLOAT && bits === 32 ? (at: number) => view.getFloat32(at, true)
            : tag === FLOAT && bits === 64 ? (at: number) => view.getFloat64(at, true) : null;
  if (!read) return null;
  const frames = Math.floor(data.length / (width * channels));
  if (frames < 1) return null;
  const samples = frames * channels;
  let sum = 0;
  for (let index = 0; index < samples; index++) {
    const value = read(data.start + index * width);
    sum += value * value;
  }
  return { durationMs: frames / sampleRate * 1000, rms: Math.sqrt(sum / samples) };
}
