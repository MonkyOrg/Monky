/** Sample rate of transmitted voice and of every noise-suppression engine. */
export const VOICE_SAMPLE_RATE = 48000;
/** Block size the noise-suppression engines process (the Web Audio render quantum). */
export const VOICE_BLOCK_SIZE = 128;
/**
 * Size of every chunk handed to the transmitted track: 10 ms, what WebRTC
 * sends per packet. Chromium treats a change in chunk size as a new audio
 * format and drops the samples WebRTC had buffered, so the size never varies.
 */
export const VOICE_CHUNK_SIZE = VOICE_SAMPLE_RATE / 100;

/** Averages planar channels into one mono signal. */
export function downmix(planes: readonly Float32Array[], frames: number): Float32Array {
  if (planes.length === 1) return planes[0].length === frames ? planes[0] : planes[0].subarray(0, frames);
  const mono = new Float32Array(frames);
  for (const plane of planes) {
    for (let index = 0; index < frames; index++) mono[index] += plane[index];
  }
  const scale = 1 / Math.max(1, planes.length);
  for (let index = 0; index < frames; index++) mono[index] *= scale;
  return mono;
}

/**
 * Applies the input volume and the voice gate to one transmitted chunk in place. A gate
 * that changes ramps across the chunk, so opening or closing it never clicks, and the
 * chunk keeps its size (VOICE_CHUNK_SIZE): silence is written as zeros, never skipped.
 */
export function applyTransmitGain(samples: Float32Array, gain: number, gateFrom: number, gateTo: number): void {
  if (gateFrom === gateTo) {
    const scale = gain * gateTo;
    if (scale === 0) samples.fill(0);
    else if (scale !== 1) for (let index = 0; index < samples.length; index++) samples[index] *= scale;
    return;
  }
  const step = (gateTo - gateFrom) / samples.length;
  for (let index = 0; index < samples.length; index++) samples[index] *= gain * (gateFrom + step * (index + 1));
}

/** Converts a continuous signal to 48 kHz by linear interpolation, keeping phase across chunks. */
export class LinearResampler {
  private rate = VOICE_SAMPLE_RATE;
  // Position of the next output sample, where 0 is the last sample of the previous chunk.
  private position = 0;
  private last = 0;

  public process(input: Float32Array, rate: number): Float32Array {
    if (rate !== this.rate) {
      this.rate = rate;
      this.position = 1;
      this.last = 0;
    }
    if (rate === VOICE_SAMPLE_RATE || input.length === 0) return input;
    const step = rate / VOICE_SAMPLE_RATE;
    const count = Math.max(0, Math.ceil((input.length - this.position) / step));
    const output = new Float32Array(count);
    let position = this.position;
    for (let index = 0; index < count; index++) {
      const whole = Math.min(Math.floor(position), input.length - 1);
      const before = whole === 0 ? this.last : input[whole - 1];
      output[index] = before + (input[whole] - before) * (position - whole);
      position += step;
    }
    this.position = position - input.length;
    this.last = input[input.length - 1];
    return output;
  }
}

/** First-in first-out sample buffer that hands out fixed-size blocks. */
export class SampleQueue {
  private buffer = new Float32Array(VOICE_SAMPLE_RATE / 10);
  private size = 0;

  public get length(): number {
    return this.size;
  }

  public push(samples: Float32Array): void {
    const needed = this.size + samples.length;
    if (needed > this.buffer.length) {
      const grown = new Float32Array(Math.max(needed, this.buffer.length * 2));
      grown.set(this.buffer.subarray(0, this.size));
      this.buffer = grown;
    }
    this.buffer.set(samples, this.size);
    this.size = needed;
  }

  /** Moves the oldest `target.length` samples into `target`; false when not enough are queued. */
  public take(target: Float32Array): boolean {
    if (this.size < target.length) return false;
    target.set(this.buffer.subarray(0, target.length));
    this.buffer.copyWithin(0, target.length, this.size);
    this.size -= target.length;
    return true;
  }
}

/** How far, in microseconds, voice timestamps may stray from the capture clock: above its jitter, below what lips show. */
const TIMELINE_TOLERANCE = 40_000;

/**
 * Timestamps output chunks by the samples already written, so they are evenly spaced
 * and always increase, and realigns them when they stray from the capture clock.
 * Lost samples would otherwise leave the voice stamped in the past for the rest of the
 * call, and whoever watches delays the camera to match it.
 */
export class SampleTimeline {
  private next: number | null = null;

  /**
   * Returns the timestamp in microseconds of a chunk of `frames` samples.
   * `capturedAt` is when the chunk's first sample was captured.
   */
  public stamp(capturedAt: number, frames: number): number {
    let timestamp = this.next ?? capturedAt;
    if (capturedAt - timestamp > TIMELINE_TOLERANCE) timestamp = capturedAt;
    const duration = frames * 1e6 / VOICE_SAMPLE_RATE;
    // Ahead of the capture, time cannot go back: it runs at half speed until the capture catches up.
    this.next = timestamp + (timestamp - capturedAt > TIMELINE_TOLERANCE ? duration / 2 : duration);
    return Math.round(timestamp);
  }
}
