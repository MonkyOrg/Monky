import { settingsStore } from '../stores/settingsStore';
import { clientLog } from './ClientLogService';
import { microphoneConstraints, type CaptureOptions, type NoiseSuppressionMode } from '@monky/client-core';
import { AUDIO_OUTPUT_CATEGORIES } from '../utils/audioPreferences';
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

/** The system default each capture of the default microphone opened, as `systemDefaultInput` describes it. */
const defaultsAtCapture = new WeakMap<MediaStream, string>();

async function listMediaDevices(): Promise<MediaDeviceInfo[]> {
  if (typeof navigator.mediaDevices?.enumerateDevices !== 'function') return [];
  try {
    return await navigator.mediaDevices.enumerateDevices();
  } catch {
    return [];
  }
}

/**
 * Describes the system default microphone, so that two descriptions differ when
 * the default changed. Desktop Chromium lists the default as an entry named after
 * the device it stands for ("Default - Headset", same group): that entry describes
 * it, and connecting a device that does not become the default changes nothing.
 * Where the browser does not say which device is the default (Android, Firefox,
 * Safari), the system picks it among the connected inputs when the microphone
 * opens, so the inputs connected describe it. Null when the browser hides the
 * devices (no media permission yet).
 */
export function systemDefaultInput(devices: readonly Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label' | 'groupId'>[]): string | null {
  const inputs = devices.filter((device) => device.kind === 'audioinput' && device.deviceId);
  if (!inputs.length) return null;
  const entry = inputs.find((device) => device.deviceId === 'default');
  const named = entry && inputs.some((device) => device !== entry && device.deviceId !== 'communications'
    && ((entry.groupId !== '' && device.groupId === entry.groupId)
      || (device.label !== '' && entry.label.endsWith(` - ${device.label}`))));
  if (entry && named) return `default:${entry.groupId}:${entry.label}`;
  return `inputs:${inputs.map((device) => device.deviceId).sort().join('\n')}`;
}

/** The system default `stream` opened, or undefined when it is not a capture of the default microphone. */
export function defaultInputAtCapture(stream: MediaStream | null): string | undefined {
  return stream ? defaultsAtCapture.get(stream) : undefined;
}

/** Lists the devices and describes the system default microphone now (`systemDefaultInput`). */
export async function currentDefaultInput(): Promise<string | null> {
  return systemDefaultInput(await listMediaDevices());
}

/**
 * Opens the system default microphone and records which device the default was,
 * so a call can tell when the system moves its default elsewhere. The devices are
 * listed as the capture starts: a default that changes right after is still seen
 * as a change. Before media permission the list is hidden, so it is read again.
 */
export async function captureDefaultMicrophone(mode: NoiseSuppressionMode, options: CaptureOptions = {}): Promise<MediaStream> {
  const listed = listMediaDevices();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints('', mode, options), video: false });
  const opened = systemDefaultInput(await listed) ?? await currentDefaultInput();
  if (opened) defaultsAtCapture.set(stream, opened);
  return stream;
}

/**
 * Opens a microphone with the constraints every capture shares. When the saved
 * microphone is not found under its ID, it is looked up by its name, saved
 * under the new ID and opened; any other failure is the caller's to handle.
 */
export async function captureMicrophone(deviceId: string, mode: NoiseSuppressionMode, options: CaptureOptions = {}): Promise<MediaStream> {
  if (!deviceId) return captureDefaultMicrophone(mode, options);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(deviceId, mode, options), video: false });
    // Choices saved before names were recorded learn theirs once the device opens.
    if (deviceId === settingsStore.selectedMicrophoneId && !Object.hasOwn(settingsStore.mediaDeviceLabels, deviceId)) {
      void refreshSavedMediaDevices();
    }
    return stream;
  } catch (error) {
    if (deviceId !== settingsStore.selectedMicrophoneId || !isMissingDeviceError(error)) throw error;
    await refreshSavedMediaDevices();
    const moved = settingsStore.selectedMicrophoneId;
    if (moved === deviceId) throw error;
    return navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(moved, mode, options), video: false });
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
