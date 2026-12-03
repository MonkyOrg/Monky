import { LIMITS, serverSoundMimeTypeOf } from '@monky/shared';
import { clientLog } from './ClientLogService';

/** The volume every app cue plays at. */
export const CUE_VOLUME = 0.6;
/**
 * Loudness a pack sound is brought down to when it is above it (RMS, about
 * -20 dBFS): a server cannot make everyone's app blast. Quieter sounds are
 * never raised.
 */
const TARGET_RMS = 0.1;
/** A sound released may still be playing (a leave cue): it is let go only after the longest a pack sound lasts. */
const RELEASE_AFTER_MS = LIMITS.SERVER_SOUND_MAX_DURATION_MS + 1000;

export interface InspectedSound {
  durationMs: number;
  /** What its volume is multiplied by, at most 1. */
  gain: number;
}

/** How long a file lasts by its own header, read without decoding it; NaN when it does not say. */
function headerDurationMs(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    let settled = false;
    const done = (ms: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
      resolve(ms);
    };
    const timer = setTimeout(() => done(Number.NaN), 5000);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => done(audio.duration * 1000), { once: true });
    audio.addEventListener('error', () => done(Number.NaN), { once: true });
    audio.src = url;
  });
}

/** Decodes run one at a time: each holds the whole sound in memory while it lasts. */
let decoding: Promise<unknown> = Promise.resolve();

/** Decodes a sound to learn how long and how loud it is; rejects what does not decode. */
function inspectSound(bytes: ArrayBuffer): Promise<InspectedSound> {
  const inspect = async (): Promise<InspectedSound> => {
    const context = new OfflineAudioContext(1, 1, 48_000);
    const buffer = await context.decodeAudioData(bytes.slice(0));
    let sum = 0;
    let samples = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let index = 0; index < data.length; index++) sum += data[index] * data[index];
      samples += data.length;
    }
    const rms = samples ? Math.sqrt(sum / samples) : 0;
    return { durationMs: buffer.duration * 1000, gain: rms > TARGET_RMS ? TARGET_RMS / rms : 1 };
  };
  const result = decoding.then(inspect, inspect);
  decoding = result.catch(() => undefined);
  return result;
}

const withinDuration = (ms: number) => Number.isFinite(ms) && ms > 0 && ms <= LIMITS.SERVER_SOUND_MAX_DURATION_MS;

/**
 * Whether a sound may be part of a pack: a supported format, within the size
 * and the duration allowed. The duration is read from the header first, so a
 * small file holding hours of audio is refused before it is ever decoded.
 */
export async function checkPackSound(bytes: ArrayBuffer): Promise<InspectedSound | null> {
  if (bytes.byteLength < 1 || bytes.byteLength > LIMITS.MAX_SERVER_SOUND_SIZE) return null;
  const type = serverSoundMimeTypeOf(new Uint8Array(bytes));
  if (!type || !withinDuration(await headerDurationMs(new Blob([bytes], { type })))) return null;
  try {
    const inspected = await inspectSound(bytes);
    return withinDuration(inspected.durationMs) ? inspected : null;
  } catch {
    return null;
  }
}

/** The body of a response, refused as soon as it passes `limit` bytes, whatever the server announced. */
async function readLimited(response: Response, limit: number): Promise<ArrayBuffer | null> {
  if (Number(response.headers.get('content-length') ?? 0) > limit) return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes.buffer;
}

/**
 * A pack sound fetched and checked as `checkPackSound` does. A sound that is
 * not one a pack may hold stays so (its address is its hash); one that could
 * not be reached may be tried again.
 */
export type FetchedPackSound = { ok: true; blob: Blob; gain: number } | { ok: false; retry: boolean };

export async function fetchPackSound(url: string, signal?: AbortSignal): Promise<FetchedPackSound> {
  let bytes: ArrayBuffer | null;
  try {
    const response = await fetch(url, { signal, credentials: 'omit' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = await readLimited(response, LIMITS.MAX_SERVER_SOUND_SIZE);
  } catch (error: unknown) {
    if (!signal?.aborted) {
      clientLog.warn('AUDIO', 'A server sound could not be reached; the app sound plays meanwhile', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return { ok: false, retry: true };
  }
  const checked = bytes ? await checkPackSound(bytes) : null;
  if (!bytes || !checked) {
    if (!signal?.aborted) clientLog.warn('AUDIO', 'A server sound was left out: too big, too long or not audio; the app sound plays instead');
    return { ok: false, retry: false };
  }
  return { ok: true, blob: new Blob([bytes], { type: serverSoundMimeTypeOf(new Uint8Array(bytes)) ?? '' }), gain: checked.gain };
}

interface Entry {
  /** `unreachable` is fetched again the next time the sound is wanted; `invalid` never, its address being its hash. */
  state: 'loading' | 'ready' | 'unreachable' | 'invalid';
  audio?: HTMLAudioElement;
  objectUrl?: string;
  abort: AbortController;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

/**
 * The sounds of the packs that may play, loaded before they are needed: a cue
 * is never fetched when it should already sound. Each one is checked first,
 * and one that fails to load, is too long or does not decode is left out, so
 * the app's own sound plays in its place.
 */
export class ServerSoundCache {
  private readonly entries = new Map<string, Entry>();

  /** Keeps exactly these sounds loaded, loading the missing ones and letting the others go. */
  public retain(urls: Iterable<string>): void {
    const wanted = new Set(urls);
    for (const url of wanted) {
      const entry = this.entries.get(url);
      if (entry?.state === 'unreachable') this.release(url);
      if (!this.entries.has(url)) this.load(url);
      else if (entry && entry.releaseTimer !== undefined) {
        clearTimeout(entry.releaseTimer);
        entry.releaseTimer = undefined;
      }
    }
    for (const [url, entry] of this.entries) {
      if (!wanted.has(url) && entry.releaseTimer === undefined) {
        entry.releaseTimer = setTimeout(() => this.release(url), RELEASE_AFTER_MS);
      }
    }
  }

  /** The loaded sound at `url`, or null while it loads, after it failed, or when it was never asked for. */
  public ready(url: string): HTMLAudioElement | null {
    const entry = this.entries.get(url);
    return entry?.state === 'ready' && entry.audio ? entry.audio : null;
  }

  public dispose(): void {
    for (const url of [...this.entries.keys()]) this.release(url);
  }

  private load(url: string): void {
    const entry: Entry = { state: 'loading', abort: new AbortController() };
    this.entries.set(url, entry);
    void fetchPackSound(url, entry.abort.signal).then((checked) => {
      if (this.entries.get(url) !== entry) return;
      if (!checked.ok) {
        entry.state = checked.retry ? 'unreachable' : 'invalid';
        return;
      }
      entry.objectUrl = URL.createObjectURL(checked.blob);
      const audio = new Audio(entry.objectUrl);
      audio.preload = 'auto';
      audio.volume = CUE_VOLUME * checked.gain;
      entry.audio = audio;
      entry.state = 'ready';
    });
  }

  private release(url: string): void {
    const entry = this.entries.get(url);
    if (!entry) return;
    this.entries.delete(url);
    if (entry.releaseTimer !== undefined) clearTimeout(entry.releaseTimer);
    entry.abort.abort();
    if (entry.audio) {
      entry.audio.pause();
      entry.audio.removeAttribute('src');
      entry.audio.load();
    }
    if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
  }
}
