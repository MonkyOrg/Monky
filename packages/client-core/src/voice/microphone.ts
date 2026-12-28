/** How the microphone is opened and which engine suppresses its noise, the same on every platform. */
export const NOISE_SUPPRESSION_MODES = ['rnnoise', 'speex', 'gtcrn', 'browser', 'off'] as const;
export type NoiseSuppressionMode = typeof NOISE_SUPPRESSION_MODES[number];
export type WorkletNoiseSuppressionMode = Exclude<NoiseSuppressionMode, 'browser' | 'off'>;

export function isNoiseSuppressionMode(value: unknown): value is NoiseSuppressionMode {
  return NOISE_SUPPRESSION_MODES.some((mode) => mode === value);
}

export function restoreNoiseSuppressionMode(mode: unknown, legacyEnabled: unknown): NoiseSuppressionMode {
  if (isNoiseSuppressionMode(mode)) return mode;
  // The old switch disabled RNNoise, not Chromium's built-in suppression.
  return legacyEnabled === false ? 'browser' : 'rnnoise';
}

export interface CaptureOptions {
  /**
   * Off only for a capture that is played back to the person: the echo canceller
   * takes that playback as echo and cuts the voice it is made of.
   */
  echoCancellation?: boolean;
}

/**
 * How every microphone is opened, so the settings preview hears the input the
 * call sends. Only the browser mode asks Chromium to suppress noise; the other
 * engines process the capture afterwards.
 */
export function microphoneConstraints(deviceId: string, mode: NoiseSuppressionMode, options: CaptureOptions = {}): MediaTrackConstraints {
  return {
    deviceId: deviceId ? { exact: deviceId } : undefined,
    channelCount: 1,
    echoCancellation: options.echoCancellation ?? true,
    noiseSuppression: mode === 'browser',
    autoGainControl: true,
  };
}
