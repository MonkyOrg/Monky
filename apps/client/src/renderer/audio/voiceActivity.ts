/**
 * Voice activity, measured the same way by the call's gate (AudioProcessor) and
 * by the level meter of the settings, so what the user calibrates is what the
 * call does. Pure: the callers own their analysers and their loops.
 */

/** Bins of a 256-point FFT at 48 kHz that hold speech: up to 6.75 kHz. */
const SPEECH_BINS = 36;
/** Top of the sensitivity slider. */
export const VAD_SENSITIVITY_MAX = 160;

export interface SpeechLevel {
  /** Mean magnitude (0-255) of the speech bins. */
  average: number;
  /** Strongest speech bin (0-255). */
  peak: number;
}

/** The speech band of a snapshot from `AnalyserNode.getByteFrequencyData`. */
export function speechLevel(bins: Uint8Array): SpeechLevel {
  const count = Math.min(SPEECH_BINS, bins.length);
  let sum = 0;
  let peak = 0;
  for (let index = 0; index < count; index++) {
    sum += bins[index];
    if (bins[index] > peak) peak = bins[index];
  }
  return { average: count ? sum / count : 0, peak };
}

/** The saved sensitivity within the slider's range; an unreadable value is the most sensitive. */
export function vadSensitivity(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(VAD_SENSITIVITY_MAX, value)) : 0;
}

/**
 * A level on the slider's own scale: the highest sensitivity at which it still
 * counts as speech. The meters draw this, so the level passes the slider's handle
 * exactly when the microphone opens. Calibrated to filter background hiss while
 * activating reliably when talking: an average above 0.8× the sensitivity (at least
 * 16) with a peak above 1.8× (at least 42), or an average above 1.4× that target.
 */
export function voiceActivityLevel({ average, peak }: SpeechLevel): number {
  const withPeak = average > 16 && peak > 42 ? Math.min(average / 0.8, peak / 1.8) : 0;
  const loud = average > 16 * 1.4 ? average / (0.8 * 1.4) : 0;
  return Math.max(withPeak, loud);
}

/** Whether a level is speech at this sensitivity. */
export function isVoiceActive(level: SpeechLevel, sensitivity: number): boolean {
  return vadSensitivity(sensitivity) < voiceActivityLevel(level);
}
