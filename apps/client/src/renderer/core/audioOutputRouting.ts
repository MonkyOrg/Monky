import { appEvents } from './EventBus';
import { emitOutsideRouting } from './sessionRouting';
import { setAudioOutputSink } from './AudioOutputSink';
import { isMissingDeviceError, movedDeviceId, refreshSavedMediaDevices } from './mediaDeviceRecovery';
import { settingsChanged, settingsStore, type SettingsUpdate } from '../stores/settingsStore';
import {
  AUDIO_OUTPUT_CATEGORIES, copyAudioOutputPreferences, normalizeAudioOutputId, resolveAudioOutput,
  type AudioOutputCategory, type AudioOutputPreferences,
} from '../utils/audioPreferences';

/** Where a sound plays: one of the advanced output categories, or the general output (alerts, soundboard). */
export type AudioOutputRoute = AudioOutputCategory | 'general';

/**
 * Moves a set of players to the devices `effectiveAudioOutput` answers when it
 * runs. A rejection means a device refused, which undoes a selection in progress.
 */
export type AudioOutputConsumer = () => Promise<void>;

export interface AudioOutputSelection {
  signal?: AbortSignal;
  /** Saves the preferences once every player moved; throwing undoes the whole selection. */
  commit?: () => void;
}

const consumers = new Set<AudioOutputConsumer>();
/** The preferences a selection is moving the players to, until they are saved or undone. */
let candidate: AudioOutputPreferences | null = null;
/** A selection is moving the players forward: a device that refuses must undo it, not fall back. */
let strictRouting = false;
let unfollowSaves: (() => void) | null = null;
let deviceWatch: AbortController | null = null;
/** Chosen outputs found disconnected: players use the system default until they return. */
const missingOutputs = new Set<string>();
/** Absent outputs already announced, so neither every sound nor every player repeats the notice. */
const announcedOutputs = new Set<string>();
const ROUTES: readonly AudioOutputRoute[] = [...AUDIO_OUTPUT_CATEGORIES, 'general'];

/**
 * The device a route plays on right now: the preferences being selected while a
 * selection runs, the saved ones otherwise. Players read it whenever they route,
 * so one that starts in the middle of a selection already joins the new device.
 */
export function effectiveAudioOutput(route: AudioOutputRoute): string {
  const preferences = candidate ?? settingsStore;
  return route === 'general' ? normalizeAudioOutputId(preferences.selectedSpeakerId) : resolveAudioOutput(preferences, route);
}

/** Players follow every change of output from registration until the returned function is called. */
export function registerAudioOutputConsumer(apply: AudioOutputConsumer): () => void {
  consumers.add(apply);
  unfollowSaves ??= appEvents.on('settings.updated', followSavedOutputs);
  watchConnectedOutputs();
  return () => {
    consumers.delete(apply);
    if (consumers.size) return;
    unfollowSaves?.();
    unfollowSaves = null;
    deviceWatch?.abort();
    deviceWatch = null;
  };
}

function markOutputMissing(deviceId: string): void {
  missingOutputs.add(deviceId);
  if (announcedOutputs.has(deviceId)) return;
  announcedOutputs.add(deviceId);
  emitOutsideRouting(() => appEvents.emit('audio.output_fallback'));
}

function markOutputPresent(deviceId: string): void {
  missingOutputs.delete(deviceId);
  announcedOutputs.delete(deviceId);
}

/**
 * Routes a player (a call, an alert, a chat video, the soundboard) to `deviceId`. A saved
 * output listed under a new ID since it was chosen is followed there; one that is not
 * connected plays on the system default instead of silencing the player, and its absence
 * is announced once. While a selection moves the players, routing is strict, so a device
 * that refuses undoes the selection.
 */
export async function routeToOutput(target: HTMLMediaElement | AudioContext, deviceId: string): Promise<void> {
  const chosen = normalizeAudioOutputId(deviceId);
  if (strictRouting) {
    await setAudioOutputSink(target, chosen);
    if (chosen) markOutputPresent(chosen);
    return;
  }
  const sinkId = missingOutputs.has(chosen) ? '' : chosen;
  try {
    await setAudioOutputSink(target, sinkId);
  } catch (error) {
    if (!sinkId || !isMissingDeviceError(error)) throw error;
    await refreshSavedMediaDevices();
    const moved = movedDeviceId(sinkId);
    if (moved) {
      await setAudioOutputSink(target, moved);
      markOutputPresent(moved);
      return;
    }
    markOutputMissing(sinkId);
    await setAudioOutputSink(target, '');
    return;
  }
  if (sinkId) markOutputPresent(sinkId);
}

/** Outputs plugged in or removed while players run: each moves to its chosen device or the default. */
function watchConnectedOutputs(): void {
  if (deviceWatch || typeof navigator === 'undefined' || !navigator.mediaDevices) return;
  const watch = new AbortController();
  deviceWatch = watch;
  navigator.mediaDevices.addEventListener('devicechange', () => {
    void followConnectedOutputs(watch.signal).catch((error: unknown) => {
      console.warn('[AudioOutputs] Could not follow the connected outputs', error);
    });
  }, { signal: watch.signal });
}

async function followConnectedOutputs(signal: AbortSignal): Promise<void> {
  // A saved output listed under a new ID is moved to it first, so it is not judged absent.
  await refreshSavedMediaDevices();
  if (signal.aborted) return;
  const devices = await navigator.mediaDevices.enumerateDevices();
  if (signal.aborted) return;
  const outputs = new Set(devices.filter((device) => device.kind === 'audiooutput' && device.deviceId)
    .map((device) => device.deviceId));
  // Without media permission Chromium hides device IDs, and no chosen device can be judged absent.
  if (!outputs.size) return;
  for (const deviceId of missingOutputs) {
    if (outputs.has(deviceId)) markOutputPresent(deviceId);
  }
  for (const route of ROUTES) {
    const chosen = effectiveAudioOutput(route);
    if (chosen && !outputs.has(chosen)) markOutputMissing(chosen);
  }
  // A selection in progress moves every player itself.
  if (!candidate) followOutputs('Some players could not follow the connected outputs');
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Audio output selection was cancelled', 'AbortError');
}

/**
 * Moves every player to `next`, one consumer at a time, then runs `commit`. When
 * a device refuses, the selection is cancelled or `commit` throws, every player
 * returns to the saved preferences and the error is rethrown.
 */
export async function routeAudioOutputs(next: AudioOutputPreferences, { signal, commit }: AudioOutputSelection = {}): Promise<void> {
  if (candidate) throw new Error('Audio output selection already in progress');
  throwIfCancelled(signal);
  const previous = copyAudioOutputPreferences(settingsStore);
  candidate = copyAudioOutputPreferences(next);
  strictRouting = true;
  try {
    for (const apply of [...consumers]) {
      await apply();
      throwIfCancelled(signal);
    }
    strictRouting = false;
    commit?.();
  } catch (error) {
    // Some players may already be on the new devices when a later one refuses.
    // Going back is not a selection: a saved device that is gone falls back to the default.
    strictRouting = false;
    candidate = previous;
    const restored = await Promise.allSettled([...consumers].map((apply) => apply()));
    if (restored.some((result) => result.status === 'rejected')) {
      console.error('[AudioOutputs] Some playback devices could not be restored', restored);
    }
    throw error;
  } finally {
    strictRouting = false;
    candidate = null;
  }
}

/** Outputs saved outside a selection, such as by another window: every player follows them. */
function followSavedOutputs(update: SettingsUpdate | undefined): void {
  if (candidate || !settingsChanged(update, 'selectedSpeakerId', 'advancedAudioOutputs', 'audioOutputDevices')) return;
  followOutputs('Some players could not follow the saved outputs');
}

function followOutputs(failureMessage: string): void {
  void Promise.allSettled([...consumers].map((apply) => apply())).then((results) => {
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length) console.warn(`[AudioOutputs] ${failureMessage}`, failures);
  });
}
