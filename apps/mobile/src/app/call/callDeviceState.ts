import type { CallDevice } from '../../../modules/monky-call';
import type { CallDeviceState } from '../../components/CallDevicePicker';
import { preferences, updateVoice } from '../preferences';
import { currentCallDevice, findSavedDevice, savedCallDevice } from './callAudio';
import { idleCallAudio, type MobileCall } from './MobileCall';

/**
 * The microphone and output as the pickers show them: in a call, the device picked and the one in
 * use; outside a call, the saved choice the next call starts with, among the devices connected now.
 */
export function callDeviceState(call: MobileCall | null): CallDeviceState {
  if (call && !call.isEnded) {
    const selected = call.audio.devices.find(device => device.id === call.audio.chosen) ?? null;
    return { audio: call.audio, selected, missing: null, inUse: currentCallDevice(call.audio) };
  }
  const audio = idleCallAudio();
  const saved = preferences().voice.audioDevice;
  const selected = findSavedDevice(audio, saved);
  return { audio, selected, missing: saved && !selected ? saved : null, inUse: null };
}

/** Picks the device for the call going on, or for the next one; either way it is kept, as on the desktop. */
export function selectCallDevice(call: MobileCall | null, device: CallDevice | null): void {
  if (call && !call.isEnded) call.selectAudioDevice(device?.id ?? null);
  else updateVoice({ audioDevice: device ? savedCallDevice(device) : null });
}
