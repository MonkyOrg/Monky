import { settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';
import { t } from '../i18n';
import { applyAudioDevice } from './applyAudioDevice';
import { audioProcessor } from './AudioProcessor';
import { routeAudioOutputs } from './audioOutputRouting';
import { currentDefaultInput, defaultInputAtCapture, refreshSavedMediaDevices } from './mediaDeviceRecovery';
import { clientLog } from './ClientLogService';
import { appEvents } from './EventBus';
import type { NoiseSuppressionMode } from '@monky/client-core';
import {
  AUDIO_OUTPUT_CATEGORIES, copyAudioOutputPreferences, resolveAudioOutput, type AudioOutputPreferences,
} from '../utils/audioPreferences';

export type AudioDeviceKind = 'input' | 'output';
/** Moves the call to another microphone (applyAudioDevice in production). */
export type AudioDeviceApplier = (kind: 'input', deviceId: string, signal?: AbortSignal) => Promise<void>;

let applyLiveDevice: AudioDeviceApplier | null = null;
let selecting = false;

/** Override the production microphone switch for isolated renderer fixtures. */
export function registerAudioDeviceApplier(apply: AudioDeviceApplier): () => void {
  applyLiveDevice = apply;
  return () => { if (applyLiveDevice === apply) applyLiveDevice = null; };
}

export function selectedAudioDevice(kind: AudioDeviceKind): string {
  return kind === 'input' ? settingsStore.selectedMicrophoneId : settingsStore.selectedSpeakerId;
}

export function populateAudioDeviceSelect(
  select: HTMLSelectElement,
  kind: AudioDeviceKind,
  devices: MediaDeviceInfo[],
  selected = selectedAudioDevice(kind),
): string {
  const available = devices.filter((device) => device.kind === (kind === 'input' ? 'audioinput' : 'audiooutput'));
  select.replaceChildren(new Option(t('audioDevices.systemDefault'), ''));
  for (const [index, device] of available.entries()) {
    if (!device.deviceId || device.deviceId === 'default') continue;
    select.add(new Option(device.label || `${t(kind === 'input' ? 'settings.microphone' : 'settings.outputDevice')} ${index + 1}`, device.deviceId));
  }
  // Older settings saved Chromium's "default" alias rather than the empty sink ID.
  const normalized = selected === 'default' ? '' : selected;
  const missing = normalized !== '' && !Array.from(select.options).some((option) => option.value === normalized);
  if (missing) {
    const unavailable = new Option(t('audioDevices.unavailableDevice'), normalized);
    unavailable.disabled = true;
    select.add(unavailable);
  }
  select.value = normalized;
  return missing ? t('audioDevices.unavailableDevice')
    : available.length === 0 ? t(kind === 'input' ? 'settings.noMicDetected' : 'audioDevices.noOutputDetected') : '';
}

export function audioDeviceError(error: unknown): string {
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
    return t('audioDevices.permissionDenied');
  }
  if (error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')) {
    return t('audioDevices.unavailableDevice');
  }
  return t('audioDevices.selectionFailed');
}

/** Why the call started without a microphone, in the user's language rather than Chromium's. */
export function microphoneFailureReason(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotFoundError' && !settingsStore.selectedMicrophoneId) {
    return t('voiceJoin.noMicrophoneFound');
  }
  if (error instanceof DOMException && error.name === 'NotReadableError') return t('voiceJoin.microphoneBusy');
  return audioDeviceError(error);
}

export async function selectAudioDevice(kind: AudioDeviceKind, deviceId: string, signal?: AbortSignal): Promise<void> {
  if (kind === 'output') {
    const next = copyAudioOutputPreferences(settingsStore);
    next.selectedSpeakerId = deviceId;
    await selectOutputs(next, [deviceId], signal);
    return;
  }
  if (selecting) throw new Error('Audio device selection already in progress');
  if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
  selecting = true;
  let applied = false;
  let previous = settingsStore.selectedMicrophoneId;
  try {
    if (deviceId && deviceId === previous) {
      // Choosing the saved microphone again (Try again) follows it to a new ID first.
      await refreshSavedMediaDevices();
      deviceId = previous = settingsStore.selectedMicrophoneId;
    }
    if (!voiceStore.currentVoiceChannelId) {
      // Validate before persisting; never attach this local permission probe to a call.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true, video: false,
      });
      stream.getTracks().forEach((track) => track.stop());
    }
    if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
    await (applyLiveDevice ?? applyAudioDevice)('input', deviceId, signal);
    applied = true;
    if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
    settingsStore.selectedMicrophoneId = deviceId;
    settingsStore.save();
    void refreshSavedMediaDevices();
    // The person chose a microphone: the call no longer waits for an earlier one to return.
    fallbackCall = null;
  } catch (error) {
    settingsStore.selectedMicrophoneId = previous;
    if (applied) {
      try {
        await (applyLiveDevice ?? applyAudioDevice)('input', previous);
      } catch (rollbackError) {
        console.error('[AudioDevices] Could not restore the previous device:', rollbackError);
      }
    }
    throw error;
  } finally {
    selecting = false;
  }
}

let microphoneRecovery: Promise<void> | null = null;
let recoveryRequested = false;
/** A loss the person has not been told about yet: the first failed recovery reports it. */
let lossUnreported = false;
/** The call runs on the system default because `deviceId`, the chosen microphone, went away. */
let fallbackCall: { channelId: string; sessionKey: string | null; deviceId: string } | null = null;

function requestMicrophoneRecovery(): void {
  if (microphoneRecovery) {
    recoveryRequested = true;
    return;
  }
  microphoneRecovery = recoverMicrophone().finally(() => {
    microphoneRecovery = null;
    if (!recoveryRequested) return;
    recoveryRequested = false;
    requestMicrophoneRecovery();
  });
}

function isCurrentCall(channelId: string, sessionKey: string | null): boolean {
  return voiceStore.currentVoiceChannelId === channelId && voiceStore.voiceSessionKey === sessionKey;
}

/**
 * Captures a microphone that ended mid-call again, through the same switch as a selection:
 * the chosen device, else the system default. The fallback is never saved as the preference,
 * and the call returns to the chosen device as soon as it is connected again.
 */
async function recoverMicrophone(): Promise<void> {
  const reportLoss = lossUnreported;
  lossUnreported = false;
  const channelId = voiceStore.currentVoiceChannelId;
  // A selection in progress replaces the microphone by itself.
  if (selecting || !channelId) return;
  const sessionKey = voiceStore.voiceSessionKey;
  if (!audioProcessor.hasLostMicrophone()) {
    await returnToChosenMicrophone(channelId, sessionKey);
    await followSystemDefault(channelId, sessionKey);
    return;
  }
  const preferred = settingsStore.selectedMicrophoneId;
  const wasFallback = fallbackCall !== null;
  for (const deviceId of preferred ? [preferred, ''] : ['']) {
    try {
      await (applyLiveDevice ?? applyAudioDevice)('input', deviceId);
    } catch (error) {
      // Leaving the call or a selection superseded the recovery.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      continue;
    }
    if (!isCurrentCall(channelId, sessionKey)) return;
    if (audioProcessor.hasLostMicrophone()) continue;
    if (deviceId === preferred) {
      fallbackCall = null;
      // Back on the chosen device at once is seamless; anything else is news.
      if (!reportLoss) appEvents.emit('voice.microphone_recovered', { outcome: 'restored' });
      else if (wasFallback) appEvents.emit('voice.microphone_recovered', { outcome: 'returned' });
    } else {
      fallbackCall = { channelId, sessionKey, deviceId: preferred };
      if (!wasFallback || !reportLoss) appEvents.emit('voice.microphone_recovered', { outcome: 'fallback' });
    }
    return;
  }
  if (reportLoss && isCurrentCall(channelId, sessionKey)) appEvents.emit('voice.microphone_disconnected');
}

/** A device change while the call runs on the default: the chosen microphone may be back. */
async function returnToChosenMicrophone(channelId: string, sessionKey: string | null): Promise<void> {
  const fallback = fallbackCall;
  if (!fallback) return;
  if (fallback.channelId !== channelId || fallback.sessionKey !== sessionKey
    || fallback.deviceId !== settingsStore.selectedMicrophoneId) {
    fallbackCall = null;
    return;
  }
  const inputs = (await navigator.mediaDevices.enumerateDevices())
    .filter((device) => device.kind === 'audioinput' && device.deviceId).map((device) => device.deviceId);
  // Without media permission Chromium hides device IDs: then trying is the only way to know.
  if (inputs.length && !inputs.includes(fallback.deviceId)) return;
  if (selecting || fallbackCall !== fallback || !isCurrentCall(channelId, sessionKey)) return;
  try {
    await (applyLiveDevice ?? applyAudioDevice)('input', fallback.deviceId);
  } catch {
    // Still not usable: the call stays on the default until the next device change.
    return;
  }
  if (fallbackCall !== fallback || !isCurrentCall(channelId, sessionKey)) return;
  fallbackCall = null;
  appEvents.emit('voice.microphone_recovered', { outcome: 'returned' });
}

/**
 * A device change while the call captures the system default: when the system now
 * has another default, the call reopens the default there. Browsers keep a capture
 * on the device it opened, and Android only picks its default when the microphone
 * opens, so without this the call stays on the old one. A device that is connected
 * without becoming the default leaves the call alone.
 */
async function followSystemDefault(channelId: string, sessionKey: string | null): Promise<void> {
  const stream = audioProcessor.getRawMicrophoneStream();
  const opened = defaultInputAtCapture(stream);
  if (!opened) return;
  const current = await currentDefaultInput();
  if (!current || current === opened) return;
  if (selecting || !isCurrentCall(channelId, sessionKey) || audioProcessor.getRawMicrophoneStream() !== stream) return;
  clientLog.info('AUDIO', 'The system default microphone changed: reopening it');
  try {
    await (applyLiveDevice ?? applyAudioDevice)('input', '');
  } catch (error) {
    // The call keeps the microphone it had; the next device change tries again.
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      clientLog.warn('AUDIO', 'Could not follow the system default microphone', { error: String(error) });
    }
  }
}
/**
 * Follows the call's microphone when it ends under the call, retries at each
 * device change while none could be opened, and moves a call on the system
 * default to the new default when it changes. Only the main window binds it.
 */
export function bindMicrophoneRecovery(): () => void {
  const devices = new AbortController();
  const offLost = appEvents.on('audio.microphone_lost', () => {
    lossUnreported = true;
    requestMicrophoneRecovery();
  });
  navigator.mediaDevices?.addEventListener('devicechange', requestMicrophoneRecovery, { signal: devices.signal });
  return () => {
    offLost();
    devices.abort();
  };
}

export async function selectAudioOutputPreferences(next: AudioOutputPreferences, signal?: AbortSignal): Promise<void> {
  const devices = new Set(AUDIO_OUTPUT_CATEGORIES.map((category) => resolveAudioOutput(next, category)));
  devices.add(next.selectedSpeakerId);
  await selectOutputs(next, devices, signal);
}

/** Checks that each device opens, moves every player to them and saves; any failure leaves everything as it was. */
async function selectOutputs(next: AudioOutputPreferences, devices: Iterable<string>, signal?: AbortSignal): Promise<void> {
  if (selecting) throw new Error('Audio device selection already in progress');
  if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
  selecting = true;
  try {
    const probe = new Audio();
    if (typeof probe.setSinkId !== 'function') throw new Error('Output selection unavailable');
    for (const deviceId of devices) {
      await probe.setSinkId(deviceId);
      if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
    }
    await routeAudioOutputs(next, { signal, commit: () => saveOutputPreferences(next) });
    void refreshSavedMediaDevices();
  } finally {
    selecting = false;
  }
}

function saveOutputPreferences(next: AudioOutputPreferences): void {
  const previous = copyAudioOutputPreferences(settingsStore);
  const assign = (preferences: AudioOutputPreferences) => {
    settingsStore.selectedSpeakerId = preferences.selectedSpeakerId;
    settingsStore.advancedAudioOutputs = preferences.advancedAudioOutputs;
    settingsStore.audioOutputDevices = { ...preferences.audioOutputDevices };
  };
  assign(next);
  try {
    settingsStore.save();
  } catch (error) {
    assign(previous);
    throw error;
  }
}

export async function selectNoiseSuppression(mode: NoiseSuppressionMode, signal?: AbortSignal): Promise<void> {
  if (selecting) throw new Error('Audio device selection already in progress');
  if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
  selecting = true;
  const previous = settingsStore.noiseSuppressionMode;
  const previousLastMode = settingsStore.lastNoiseSuppressionMode;
  let applied = false;
  try {
    await audioProcessor.setNoiseSuppression(mode, signal);
    applied = true;
    if (signal?.aborted) throw new DOMException('Selection cancelled', 'AbortError');
    settingsStore.noiseSuppressionMode = mode;
    if (mode !== 'off') settingsStore.lastNoiseSuppressionMode = mode;
    settingsStore.save();
  } catch (error) {
    settingsStore.noiseSuppressionMode = previous;
    settingsStore.lastNoiseSuppressionMode = previousLastMode;
    if (applied) await audioProcessor.setNoiseSuppression(previous);
    throw error;
  } finally {
    selecting = false;
  }
}
