import { normalizeAudioOutputId } from '../utils/audioPreferences';
import { appEvents } from './EventBus';
import { clientLog } from './ClientLogService';
import { isSelectingAudioOutputs } from './audioOutputRouting';
import { isMissingDeviceError, movedDeviceId, refreshSavedMediaDevices } from './mediaDeviceRecovery';

type AudioOutputSink = HTMLMediaElement | AudioContext;
const pending = new WeakMap<AudioOutputSink, Promise<void>>();
/** Saved outputs the person was told are missing, so each absence is said once. */
const announcedMissing = new Set<string>();

/**
 * A saved output that is not connected (unplugged, or listed under a new ID since the
 * choice was saved) is followed to its new ID or, failing that, replaced by the system
 * default, said once, instead of leaving the player silent. While a selection moves the
 * players, a refusal still rejects, so the selection is undone.
 */
async function applySavedOutput(setSink: (sinkId: string) => Promise<void>, current: () => unknown, sinkId: string): Promise<void> {
  try {
    await setSink(sinkId);
    announcedMissing.delete(sinkId);
    return;
  } catch (error) {
    if (!sinkId || isSelectingAudioOutputs() || !isMissingDeviceError(error)) throw error;
  }
  await refreshSavedMediaDevices();
  const moved = movedDeviceId(sinkId);
  if (moved) {
    await setSink(moved);
    return;
  }
  if (!announcedMissing.has(sinkId)) {
    announcedMissing.add(sinkId);
    clientLog.warn('AUDIO', 'Saved output device not found, playing on the system default');
    appEvents.emit('audio.output_fallback');
  }
  if (current() !== '') await setSink('');
}

export function setAudioOutputSink(target: AudioOutputSink, deviceId: string): Promise<void> {
  const sinkId = normalizeAudioOutputId(deviceId);
  const apply = async () => {
    const setSink = target.setSinkId;
    if (typeof setSink !== 'function') {
      if (sinkId) throw new Error('Audio output selection is unavailable');
      return;
    }
    if (target.sinkId !== sinkId) await applySavedOutput((id) => setSink.call(target, id), () => target.sinkId, sinkId);
  };
  // Serialize initial routing, live changes and rollback on each individual sink.
  const change = (pending.get(target) ?? Promise.resolve()).then(apply, apply);
  pending.set(target, change);
  return change;
}
