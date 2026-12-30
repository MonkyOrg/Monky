import type { NoiseSuppressionMode } from '@monky/client-core';
import { DEFAULT_PHONE_QUALITY, restorePhoneQuality, type NamedQuality } from './call/phoneQuality';
import { restoreSavedCallDevice, type SavedCallDevice } from './call/callAudio';

/** Open microphone, or held while a button is pressed (push to talk), as the desktop names them. */
export const VOICE_INPUT_MODES = ['voice_activity', 'push_to_talk'] as const;
export type VoiceInputMode = typeof VOICE_INPUT_MODES[number];

/**
 * The noise suppression a phone can run: the system's own (WebRTC) or none.
 * RNNoise, Speex and GTCRN run in the desktop's audio processing, which the phone does not have.
 */
export const PHONE_NOISE_MODES = ['browser', 'off'] as const satisfies readonly NoiseSuppressionMode[];
export type PhoneNoiseMode = typeof PHONE_NOISE_MODES[number];

/** How long the microphone stays open after the button is let go, in milliseconds. */
export const PTT_RELEASE_DELAYS = [0, 200, 500, 1000, 2000] as const;

export interface VoicePreferences {
  inputMode: VoiceInputMode;
  pttReleaseDelay: number;
  pttSoundCue: boolean;
  noiseSuppression: PhoneNoiseMode;
  /** The microphone and output picked for calls; null follows the system default. */
  audioDevice: SavedCallDevice | null;
  /** The camera keeps filming with the phone locked or another app open; off, only with Monky on screen. */
  cameraInBackground: boolean;
  /** What this phone sends in calls: camera, screen and voice (the desktop's quality profiles). */
  quality: NamedQuality;
}

export const DEFAULT_VOICE: Readonly<VoicePreferences> = {
  inputMode: 'voice_activity',
  pttReleaseDelay: 200,
  pttSoundCue: true,
  noiseSuppression: 'browser',
  audioDevice: null,
  cameraInBackground: true,
  quality: DEFAULT_PHONE_QUALITY,
};

/** A saved choice, value by value: anything damaged or unknown falls back to the default. */
export function restoreVoice(value: unknown): VoicePreferences {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_VOICE };
  const read = (key: keyof VoicePreferences): unknown => (key in value ? Reflect.get(value, key) : undefined);
  const inputMode = VOICE_INPUT_MODES.find(mode => mode === read('inputMode'));
  const noise = PHONE_NOISE_MODES.find(mode => mode === read('noiseSuppression'));
  const delay = PTT_RELEASE_DELAYS.find(option => option === read('pttReleaseDelay'));
  const cue = read('pttSoundCue');
  const background = read('cameraInBackground');
  return {
    inputMode: inputMode ?? DEFAULT_VOICE.inputMode,
    pttReleaseDelay: delay ?? DEFAULT_VOICE.pttReleaseDelay,
    pttSoundCue: typeof cue === 'boolean' ? cue : DEFAULT_VOICE.pttSoundCue,
    noiseSuppression: noise ?? DEFAULT_VOICE.noiseSuppression,
    audioDevice: restoreSavedCallDevice(read('audioDevice')),
    cameraInBackground: typeof background === 'boolean' ? background : DEFAULT_VOICE.cameraInBackground,
    quality: restorePhoneQuality(read('quality')),
  };
}
