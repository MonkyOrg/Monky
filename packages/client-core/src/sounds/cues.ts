/**
 * The app's short cues that are synthesized rather than recorded: the same
 * notes on every platform. The desktop plays them through the Web Audio API;
 * the phone renders them to a WAV once (`renderCueWav`) and plays the file.
 */
export type SynthCueKey = 'screen_share_start' | 'screen_share_stop' | 'chat_message' | 'ptt_press' | 'ptt_release'
  | 'reconnecting' | 'attention';

/** One sine tone: when it starts after the cue begins, its pitch and how long it sounds, in seconds. */
export interface CueVoice {
  at: number;
  freq: number;
  length: number;
}

/**
 * An exponential swell from silence to `peak` at `attack`, back to silence at
 * `release` (seconds from where the envelope starts), as Web Audio ramps it.
 */
export interface CueEnvelope {
  peak: number;
  attack: number;
  release: number;
}

export interface SynthCue {
  voices: readonly CueVoice[];
  envelope: CueEnvelope;
  /** Each voice swells on its own; otherwise one envelope from the start shapes them all. */
  envelopePerVoice: boolean;
  /** Overtones of every voice: a multiple of its pitch and its level. */
  partials: ReadonlyArray<readonly [multiple: number, level: number]>;
  /** The whole cue rung again: how many times and how far apart, in seconds. */
  repeat: { count: number; every: number };
}

/** How long the "Chamar a atenção" chime rings. */
export const ATTENTION_CUE_MS = 2700;

/** The level Web Audio ramps from and back to: silence, since an exponential ramp cannot reach zero. */
export const CUE_FLOOR = 0.0001;

const PURE: SynthCue['partials'] = [[1, 1]];
const ONCE = { count: 1, every: 0 };
const twoNotes = (first: number, second: number, gap: number, length: number): CueVoice[] => [
  { at: 0, freq: first, length },
  { at: gap, freq: second, length },
];

export const SYNTH_CUES: Readonly<Record<SynthCueKey, SynthCue>> = {
  // A rising interval says "started", a falling one "stopped".
  screen_share_start: {
    voices: twoNotes(523.25, 783.99, 0.13, 0.16), envelope: { peak: 0.25, attack: 0.02, release: 0.34 },
    envelopePerVoice: false, partials: PURE, repeat: ONCE,
  },
  screen_share_stop: {
    voices: twoNotes(783.99, 523.25, 0.13, 0.16), envelope: { peak: 0.25, attack: 0.02, release: 0.34 },
    envelopePerVoice: false, partials: PURE, repeat: ONCE,
  },
  // A light ascending blip (E5 → B5), lighter and shorter than the screen cue (#152).
  chat_message: {
    voices: twoNotes(659.25, 987.77, 0.07, 0.1), envelope: { peak: 0.18, attack: 0.015, release: 0.2 },
    envelopePerVoice: false, partials: PURE, repeat: ONCE,
  },
  ptt_press: {
    voices: [{ at: 0, freq: 620, length: 0.08 }], envelope: { peak: 0.12, attack: 0.01, release: 0.08 },
    envelopePerVoice: false, partials: PURE, repeat: ONCE,
  },
  ptt_release: {
    voices: [{ at: 0, freq: 440, length: 0.08 }], envelope: { peak: 0.12, attack: 0.01, release: 0.08 },
    envelopePerVoice: false, partials: PURE, repeat: ONCE,
  },
  // A gentle falling minor third (A4 → F4) while a call reconnects (#553).
  reconnecting: {
    voices: twoNotes(440, 349.23, 0.16, 0.2), envelope: { peak: 0.16, attack: 0.02, release: 0.4 },
    envelopePerVoice: false, partials: PURE, repeat: ONCE,
  },
  // A bright rising chime (A5 → D6) rung three times, louder and longer than every other cue,
  // with a quieter octave above that gives the sine the shimmer of a bell.
  attention: {
    voices: twoNotes(880, 1174.66, 0.16, 0.62), envelope: { peak: 0.3, attack: 0.015, release: 0.6 },
    envelopePerVoice: true, partials: [[1, 1], [2, 0.25]], repeat: { count: 3, every: ATTENTION_CUE_MS / 1000 / 3 },
  },
};

/** The envelope's level `elapsed` seconds after it starts. */
export function cueEnvelopeAt(envelope: CueEnvelope, elapsed: number): number {
  if (elapsed <= 0) return CUE_FLOOR;
  if (elapsed <= envelope.attack) return CUE_FLOOR * (envelope.peak / CUE_FLOOR) ** (elapsed / envelope.attack);
  if (elapsed <= envelope.release) {
    return envelope.peak * (CUE_FLOOR / envelope.peak) ** ((elapsed - envelope.attack) / (envelope.release - envelope.attack));
  }
  return CUE_FLOOR;
}

/** Where each ring of the cue starts, in seconds. */
export function cueRings(cue: SynthCue): number[] {
  return Array.from({ length: cue.repeat.count }, (_, index) => index * cue.repeat.every);
}

/** The cue as mono samples between -1 and 1. */
export function renderCueSamples(cue: SynthCue, sampleRate: number): Float32Array {
  const rings = cueRings(cue);
  const duration = Math.max(...rings.flatMap(ring => cue.voices.map(voice => ring + voice.at + voice.length)));
  const samples = new Float32Array(Math.ceil(duration * sampleRate));
  for (const ring of rings) {
    for (const voice of cue.voices) {
      const start = ring + voice.at;
      const envelopeStart = cue.envelopePerVoice ? start : ring;
      const first = Math.ceil(start * sampleRate);
      const last = Math.min(samples.length, Math.ceil((start + voice.length) * sampleRate));
      for (let index = first; index < last; index++) {
        const time = index / sampleRate;
        const level = cueEnvelopeAt(cue.envelope, time - envelopeStart);
        let value = 0;
        for (const [multiple, partial] of cue.partials) value += partial * Math.sin(2 * Math.PI * voice.freq * multiple * (time - start));
        samples[index] += value * level;
      }
    }
  }
  for (let index = 0; index < samples.length; index++) samples[index] = Math.max(-1, Math.min(1, samples[index]));
  return samples;
}

/** Mono 16-bit PCM samples as the bytes of a WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.round(sample * 0x7fff), true));
  return bytes;
}

/** A synthesized cue as a WAV file. */
export function renderCueWav(key: SynthCueKey, sampleRate = 44_100): Uint8Array {
  return encodeWav(renderCueSamples(SYNTH_CUES[key], sampleRate), sampleRate);
}
