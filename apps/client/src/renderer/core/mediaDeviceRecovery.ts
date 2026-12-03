import { settingsStore } from '../stores/settingsStore';
import { clientLog } from './ClientLogService';
import { AUDIO_OUTPUT_CATEGORIES, microphoneConstraints, type NoiseSuppressionMode } from '../utils/audioPreferences';
import { reconcileSavedMediaDevices, type ListedMediaDevice, type SavedMediaDevices } from '../utils/savedMediaDevices';

/** Old ID to new ID of every saved device found again under another ID. */
const movedIds = new Map<string, string>();

function savedChoices(): SavedMediaDevices {
  return {
    selectedMicrophoneId: settingsStore.selectedMicrophoneId,
    selectedSpeakerId: settingsStore.selectedSpeakerId,
    audioOutputDevices: { ...settingsStore.audioOutputDevices },
    selectedCameraId: settingsStore.selectedCameraId,
    mediaDeviceLabels: { ...settingsStore.mediaDeviceLabels },
  };
}

/**
 * Brings the saved device choices up to date with the devices listed now: a
 * choice whose ID changed is found again by its name and saved under the new
 * ID, and the name of each connected choice is recorded for the next time.
 * Answers whether a choice moved to another ID.
 */
export function recoverSavedMediaDevices(devices: readonly ListedMediaDevice[]): boolean {
  const saved = savedChoices();
  const next = reconcileSavedMediaDevices(saved, devices);
  if (!next) return false;
  const pairs: Array<[string, string | null, string | null]> = [
    ['microphone', saved.selectedMicrophoneId, next.selectedMicrophoneId],
    ['speaker', saved.selectedSpeakerId, next.selectedSpeakerId],
    ...AUDIO_OUTPUT_CATEGORIES.map((category): [string, string | null, string | null] =>
      [`${category} output`, saved.audioOutputDevices[category], next.audioOutputDevices[category]]),
    ['camera', saved.selectedCameraId, next.selectedCameraId],
  ];
  const changed = pairs.filter(([, before, after]) => before !== after);
  const moved = changed.map(([device]) => device);
  Object.assign(settingsStore, next);
  try {
    settingsStore.save();
  } catch (error) {
    Object.assign(settingsStore, saved);
    clientLog.warn('AUDIO', 'Could not save the devices found again', { error: String(error) });
    return false;
  }
  for (const [, before, after] of changed) if (before && after) movedIds.set(before, after);
  if (moved.length) clientLog.info('AUDIO', 'Saved devices found again by name under a new ID', { devices: moved });
  return moved.length > 0;
}

/** Lists the devices and runs `recoverSavedMediaDevices`; a listing failure changes nothing. */
export async function refreshSavedMediaDevices(): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.enumerateDevices !== 'function') return false;
  try {
    return recoverSavedMediaDevices(await navigator.mediaDevices.enumerateDevices());
  } catch (error) {
    clientLog.warn('AUDIO', 'Could not list media devices', { error: String(error) });
    return false;
  }
}

/** The ID a saved device was found again under, for players and captures still holding the old one. */
export function movedDeviceId(deviceId: string): string | undefined {
  return movedIds.get(deviceId);
}

/** Chromium's answer for a device ID it does not list: the device is gone or has another ID now. */
export function isMissingDeviceError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'NotFoundError') return true;
  const constraint = 'constraint' in error ? error.constraint : undefined;
  return error.name === 'OverconstrainedError' && (!constraint || constraint === 'deviceId');
}

/**
 * Opens a microphone with the constraints every capture shares. When the saved
 * microphone is not found under its ID, it is looked up by its name, saved
 * under the new ID and opened; any other failure is the caller's to handle.
 */
export async function captureMicrophone(deviceId: string, mode: NoiseSuppressionMode): Promise<MediaStream> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(deviceId, mode), video: false });
    // Choices saved before names were recorded learn theirs once the device opens.
    if (deviceId && deviceId === settingsStore.selectedMicrophoneId && !Object.hasOwn(settingsStore.mediaDeviceLabels, deviceId)) {
      void refreshSavedMediaDevices();
    }
    return stream;
  } catch (error) {
    if (!deviceId || deviceId !== settingsStore.selectedMicrophoneId || !isMissingDeviceError(error)) throw error;
    await refreshSavedMediaDevices();
    const moved = settingsStore.selectedMicrophoneId;
    if (moved === deviceId) throw error;
    return navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(moved, mode), video: false });
  }
}

/** Keeps the saved choices current from startup and whenever a device is connected or removed. */
export function bindSavedMediaDeviceRecovery(): () => void {
  const media = navigator.mediaDevices;
  if (!media) return () => {};
  const refresh = () => { void refreshSavedMediaDevices(); };
  media.addEventListener('devicechange', refresh);
  refresh();
  return () => media.removeEventListener('devicechange', refresh);
}
