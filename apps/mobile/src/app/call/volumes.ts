/** Volumes as the desktop keeps them: percent of the original, 100 by default, amplified up to 200. */
export const NORMAL_VOLUME = 100;
export const MAX_VOLUME = 200;
const MAX_ENTRIES = 1000;

export type Volumes = Readonly<Record<string, number>>;

export function readVolume(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(MAX_VOLUME, Math.round(value))) : NORMAL_VOLUME;
}

/** Only what differs from the normal volume is kept, so people never adjusted take no room. */
export function readVolumes(value: unknown): Record<string, number> {
  const volumes: Record<string, number> = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return volumes;
  for (const [id, own] of Object.entries(value).slice(-MAX_ENTRIES)) {
    const volume = readVolume(own);
    if (id.length <= 256 && volume !== NORMAL_VOLUME) volumes[id] = volume;
  }
  return volumes;
}

export function withVolume(volumes: Volumes, id: string, volume: number): Record<string, number> {
  const next = { ...volumes };
  delete next[id];
  if (readVolume(volume) !== NORMAL_VOLUME) next[id] = readVolume(volume);
  return next;
}

export function volumeOf(volumes: Volumes, id: string): number {
  return Object.hasOwn(volumes, id) ? volumes[id] : NORMAL_VOLUME;
}

/** The call's general volume multiplies each person's and each screen's own. 1 plays the track as it came. */
export function trackGain(own: number, output: number): number {
  return (own / NORMAL_VOLUME) * (output / NORMAL_VOLUME);
}

/** react-native-webrtc plays remote audio by itself; its tracks take a gain from 0 to 10. */
export function setTrackVolume(track: MediaStreamTrack, gain: number): void {
  if (track.kind !== 'audio') return;
  if ('_setVolume' in track && typeof track._setVolume === 'function') track._setVolume(gain);
}
