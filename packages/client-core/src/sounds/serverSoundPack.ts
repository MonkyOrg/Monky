import { APP_SOUND_KEYS, LIMITS, SERVER_SOUND_PATH, isAppSoundKey, type AppSoundKey, type ServerSoundPack } from '@monky/shared';

/**
 * Whose sounds the app plays (server-sound-pack): Monky's own, the default
 * on every server, or the pack of one server the person chose.
 */
export type ServerSoundPackMode = 'off' | 'pinned';
export const SERVER_SOUND_PACK_MODES: readonly ServerSoundPackMode[] = ['off', 'pinned'];

/** The sounds of a pack, as addresses the app can load. */
export type PackSounds = Partial<Record<AppSoundKey, string>>;

/**
 * The pack chosen to play, as it was last seen: the server may be offline or
 * not connected, and its pack still plays from these addresses.
 */
export interface PinnedSoundPack {
  sessionKey: string;
  serverName: string;
  sounds: PackSounds;
}

/** Servers whose offer the person asked never to see again, by server id, kept within this many. */
export const MAX_MUTED_SOUND_PACK_OFFERS = 500;

const PACK_SOUND_URL = new RegExp(`^https?://[^\\s"'<>\`/?#]+${SERVER_SOUND_PATH.source.slice(1)}`, 'u');

/** A pack sound's full address: a server's own `/server-sounds/<hash>.<ext>`, never anything else. */
export function isPackSoundUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2048 && PACK_SOUND_URL.test(value);
}

/** The pack of a server, resolved against the address that server answers on. */
export function packSounds(pack: ServerSoundPack | undefined, httpBaseUrl: string): PackSounds {
  const sounds: PackSounds = {};
  if (!pack || !httpBaseUrl) return sounds;
  for (const key of APP_SOUND_KEYS) {
    const url = pack[key]?.url;
    const absolute = url ? `${httpBaseUrl}${url}` : '';
    if (isPackSoundUrl(absolute)) sounds[key] = absolute;
  }
  return sounds;
}

/**
 * Whether to offer a server's sounds, on connecting to it or joining its call:
 * only when it has some, the person is not using them already, and was not
 * offered them since the app opened nor asked never to be for this server.
 */
export function shouldOfferSoundPack(options: {
  hasPack: boolean;
  serverId: string;
  sessionKey: string;
  mode: ServerSoundPackMode;
  pinnedKey: string | null;
  offeredThisRun: ReadonlySet<string>;
  muted: readonly string[];
}): boolean {
  return options.hasPack
    && !(options.mode === 'pinned' && options.pinnedKey === options.sessionKey)
    && !options.offeredThisRun.has(options.serverId)
    && !options.muted.includes(options.serverId);
}

/** A saved pinned pack, or null when what was saved is not one. */
export function readPinnedSoundPack(value: unknown): PinnedSoundPack | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { sessionKey, serverName, sounds } = value as Record<string, unknown>;
  if (typeof sessionKey !== 'string' || !sessionKey || sessionKey.length > 512
    || typeof serverName !== 'string' || serverName.length > 200
    || !sounds || typeof sounds !== 'object' || Array.isArray(sounds)) return null;
  const read: PackSounds = {};
  for (const [key, url] of Object.entries(sounds)) {
    if (isAppSoundKey(key) && isPackSoundUrl(url)) read[key] = url;
  }
  return { sessionKey, serverName, sounds: read };
}

/** The saved list of servers never to offer again; whatever is not a server id is dropped. */
export function readMutedSoundPackOffers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128);
  return [...new Set(ids)].slice(-MAX_MUTED_SOUND_PACK_OFFERS);
}

export function samePackSounds(a: PackSounds, b: PackSounds): boolean {
  return APP_SOUND_KEYS.every(key => a[key] === b[key]);
}

/** Whether a server has sounds of its own in its pack. */
export function hasPackSounds(pack: ServerSoundPack | undefined): boolean {
  return Boolean(pack && Object.keys(pack).length);
}

/** The name a pack sound's address gives it, `<sha-256>.<ext>`: the same bytes always, so a copy kept under it stays valid. */
export function packSoundFileName(url: string): string | null {
  return isPackSoundUrl(url) ? url.slice(url.lastIndexOf('/') + 1) : null;
}

/**
 * Loudness a pack sound is brought down to when it is above it (RMS, about
 * -20 dBFS): a server cannot make everyone's app blast. Quieter sounds are
 * never raised.
 */
export const PACK_SOUND_TARGET_RMS = 0.1;

/** What a pack sound's volume is multiplied by, at most 1, from how loud it is (RMS between 0 and 1). */
export function packSoundGain(rms: number): number {
  return Number.isFinite(rms) && rms > PACK_SOUND_TARGET_RMS ? PACK_SOUND_TARGET_RMS / rms : 1;
}

/** Whether a sound lasts what a pack sound may: more than nothing, up to the limit. */
export function packSoundDurationAllowed(ms: number): boolean {
  return Number.isFinite(ms) && ms > 0 && ms <= LIMITS.SERVER_SOUND_MAX_DURATION_MS;
}
