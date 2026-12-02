import { AUDIO_OUTPUT_CATEGORIES, type AudioOutputDevices } from './audioPreferences';

/** The device choices saved on this computer, and the name each chosen device had. */
export interface SavedMediaDevices {
  selectedMicrophoneId: string;
  selectedSpeakerId: string;
  audioOutputDevices: AudioOutputDevices;
  selectedCameraId: string;
  /** Device name by device ID, kept only for the IDs above. */
  mediaDeviceLabels: Record<string, string>;
}

/** The kind and name of a connected device: what `enumerateDevices` lists. */
export type ListedMediaDevice = Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label'>;

const MAX_LABELS = 16;
const MAX_LABEL_LENGTH = 512;
/** Chromium's aliases for the system's current device: they never go stale. */
const SYSTEM_ALIASES = new Set(['', 'default', 'communications']);

export function restoreMediaDeviceLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value).filter((entry): entry is [string, string] => {
    const [deviceId, label] = entry;
    return !SYSTEM_ALIASES.has(deviceId) && deviceId.length <= MAX_LABEL_LENGTH
      && typeof label === 'string' && label.length > 0 && label.length <= MAX_LABEL_LENGTH;
  });
  return Object.fromEntries(entries.slice(0, MAX_LABELS));
}

function labelOf(labels: Record<string, string>, deviceId: string): string | undefined {
  return Object.hasOwn(labels, deviceId) ? labels[deviceId] : undefined;
}

/** Windows numbers a device plugged into another port: "Microfone (2- USB Audio)". */
function withoutPortNumber(label: string): string {
  return label.replace(/\(\d+- /g, '(').trim();
}

/**
 * Device IDs change when Chromium's ID salt is reset or the system re-enumerates
 * a device (another USB port, a driver update), while the name stays. A saved
 * ID that is no longer listed is matched by the name it had, when exactly one
 * connected device of the same kind carries it; otherwise the choice is kept
 * as it is, since the device may come back.
 */
function resolveDeviceId(
  deviceId: string, kind: MediaDeviceKind, devices: readonly ListedMediaDevice[], labels: Record<string, string>,
): string {
  if (SYSTEM_ALIASES.has(deviceId)) return deviceId;
  // Without media permission IDs are hidden, and no saved device can be judged absent.
  const listed = devices.filter((device) => device.kind === kind && device.deviceId);
  if (!listed.length || listed.some((device) => device.deviceId === deviceId)) return deviceId;
  const label = labelOf(labels, deviceId);
  if (!label) return deviceId;
  const candidates = listed.filter((device) => !SYSTEM_ALIASES.has(device.deviceId));
  const exact = candidates.filter((device) => device.label === label);
  if (exact.length) return exact.length === 1 ? exact[0].deviceId : deviceId;
  const renumbered = candidates.filter((device) => withoutPortNumber(device.label) === withoutPortNumber(label));
  return renumbered.length === 1 ? renumbered[0].deviceId : deviceId;
}

/**
 * The saved choices with every stale ID replaced by the connected device of the
 * same name, and the name of every chosen device that is connected recorded;
 * `null` when nothing changes.
 */
export function reconcileSavedMediaDevices(
  saved: SavedMediaDevices, devices: readonly ListedMediaDevice[],
): SavedMediaDevices | null {
  const labels = saved.mediaDeviceLabels;
  const audioOutputDevices = { ...saved.audioOutputDevices };
  for (const category of AUDIO_OUTPUT_CATEGORIES) {
    const deviceId = audioOutputDevices[category];
    if (deviceId !== null) audioOutputDevices[category] = resolveDeviceId(deviceId, 'audiooutput', devices, labels);
  }
  const next: SavedMediaDevices = {
    selectedMicrophoneId: resolveDeviceId(saved.selectedMicrophoneId, 'audioinput', devices, labels),
    selectedSpeakerId: resolveDeviceId(saved.selectedSpeakerId, 'audiooutput', devices, labels),
    audioOutputDevices,
    selectedCameraId: resolveDeviceId(saved.selectedCameraId, 'videoinput', devices, labels),
    mediaDeviceLabels: {},
  };
  const chosen: Array<[string | null, MediaDeviceKind]> = [
    [next.selectedMicrophoneId, 'audioinput'],
    [next.selectedSpeakerId, 'audiooutput'],
    ...AUDIO_OUTPUT_CATEGORIES.map((category): [string | null, MediaDeviceKind] => [audioOutputDevices[category], 'audiooutput']),
    [next.selectedCameraId, 'videoinput'],
  ];
  const recorded: Array<[string, string]> = [];
  for (const [deviceId, kind] of chosen) {
    if (deviceId === null || SYSTEM_ALIASES.has(deviceId)) continue;
    const label = devices.find((device) => device.kind === kind && device.deviceId === deviceId)?.label || labelOf(labels, deviceId);
    if (label) recorded.push([deviceId, label.slice(0, MAX_LABEL_LENGTH)]);
  }
  next.mediaDeviceLabels = Object.fromEntries(recorded);
  const unchanged = next.selectedMicrophoneId === saved.selectedMicrophoneId
    && next.selectedSpeakerId === saved.selectedSpeakerId
    && next.selectedCameraId === saved.selectedCameraId
    && AUDIO_OUTPUT_CATEGORIES.every((category) => audioOutputDevices[category] === saved.audioOutputDevices[category])
    && sameLabels(next.mediaDeviceLabels, labels);
  return unchanged ? null : next;
}

function sameLabels(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => labelOf(b, key) === a[key]);
}