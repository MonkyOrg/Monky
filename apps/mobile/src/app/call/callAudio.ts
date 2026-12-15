import type { CallAudio, CallDevice, CallDeviceKind } from '../../../modules/monky-call';

/** The phone's own devices first, then each kind of headset. */
export const CALL_DEVICE_KINDS: readonly CallDeviceKind[] = ['speaker', 'earpiece', 'wired', 'usb', 'bluetooth', 'hearingAid', 'car'];

export const NO_CALL_AUDIO: CallAudio = { devices: [], current: null, chosen: null };

/**
 * The device the person picked, kept between calls as the desktop keeps its microphone and output:
 * by kind, and by name for a headset, because Android numbers a device again each time it connects.
 */
export interface SavedCallDevice {
  kind: CallDeviceKind;
  name: string;
}

/** The microphone choices: the system default, the phone's own microphone, or a headset's. */
export const SYSTEM_DEFAULT = 'default';
export const PHONE_MICROPHONE = 'phone';

function deviceId(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/**
 * The native module's report as the app keeps it: kinds it doesn't know are left out,
 * an empty id means none (iOS cannot send null), and an id must be one of the devices.
 */
export function readCallAudio(report: unknown): CallAudio {
  if (typeof report !== 'object' || report === null) return NO_CALL_AUDIO;
  const listed: unknown = Reflect.get(report, 'devices');
  const devices: CallDevice[] = [];
  for (const entry of Array.isArray(listed) ? listed : []) {
    if (typeof entry !== 'object' || entry === null) continue;
    const kind = CALL_DEVICE_KINDS.find(known => known === Reflect.get(entry, 'kind'));
    const id = deviceId(Reflect.get(entry, 'id'));
    const name: unknown = Reflect.get(entry, 'name');
    if (kind && id && !devices.some(device => device.id === id)) {
      devices.push({ id, kind, name: typeof name === 'string' ? name.trim() : '', microphone: Reflect.get(entry, 'microphone') === true });
    }
  }
  devices.sort((a, b) => CALL_DEVICE_KINDS.indexOf(a.kind) - CALL_DEVICE_KINDS.indexOf(b.kind));
  const known = (value: unknown) => {
    const id = deviceId(value);
    return id && devices.some(device => device.id === id) ? id : null;
  };
  return { devices, current: known(Reflect.get(report, 'current')), chosen: known(Reflect.get(report, 'chosen')) };
}

export function currentCallDevice(audio: CallAudio): CallDevice | null {
  return audio.devices.find(device => device.id === audio.current) ?? null;
}

/** Whether the call could sound anywhere else than where it sounds now. */
export function hasCallDeviceChoice(audio: CallAudio): boolean {
  return audio.devices.length > 1;
}

export function savedCallDevice(device: CallDevice): SavedCallDevice {
  return { kind: device.kind, name: device.kind === 'speaker' || device.kind === 'earpiece' ? '' : device.name };
}

/** The connected device a saved choice names, if it is connected now. */
export function findSavedDevice(audio: CallAudio, saved: SavedCallDevice | null): CallDevice | null {
  if (!saved) return null;
  const sameKind = audio.devices.filter(device => device.kind === saved.kind);
  return sameKind.find(device => device.name === saved.name) ?? (saved.name ? null : sameKind[0] ?? null);
}

/** The headsets that hear with their own microphone, the ones the microphone list offers. */
export function microphoneDevices(audio: CallAudio): CallDevice[] {
  return audio.devices.filter(device => device.microphone);
}

/** What a device choice means for the microphone: a headset's own, or the phone's. */
export function microphoneChoice(device: CallDevice | null): string {
  if (!device) return SYSTEM_DEFAULT;
  return device.microphone ? device.id : PHONE_MICROPHONE;
}

/**
 * The device a microphone choice leads to, since the phone hears and plays a call on one device:
 * the phone's microphone keeps the speaker, earpiece or headphones in use, and otherwise moves the
 * call to the speaker, as the system default does without a headset.
 */
export function deviceForMicrophone(audio: CallAudio, choice: string, inUse: CallDevice | null): CallDevice | null {
  if (choice === SYSTEM_DEFAULT) return null;
  if (choice !== PHONE_MICROPHONE) return audio.devices.find(device => device.id === choice) ?? null;
  if (inUse && !inUse.microphone) return inUse;
  return audio.devices.find(device => device.kind === 'speaker') ?? audio.devices.find(device => device.kind === 'earpiece') ?? null;
}

/** A saved choice as it came back from storage; anything damaged is no choice (the system default). */
export function restoreSavedCallDevice(value: unknown): SavedCallDevice | null {
  if (typeof value !== 'object' || value === null) return null;
  const kind = CALL_DEVICE_KINDS.find(known => known === Reflect.get(value, 'kind'));
  const name: unknown = Reflect.get(value, 'name');
  return kind && typeof name === 'string' ? { kind, name } : null;
}
