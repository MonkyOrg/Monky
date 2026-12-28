import { Permission, type ServerDetails } from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';
import { afkChannelIdOf } from '../admin/channels';

/** Why this person's soundboard sounds do not reach a call, or the server, as the soundboard tells it. */
export type SoundboardRestriction =
  | 'soundboard.disabledByAdmin'
  | 'soundboard.noPermission'
  | 'soundboard.noChannelPermission'
  | 'soundboard.noSpeakPermission'
  | 'afk.muted';

type SoundboardStore = Pick<ServerStore, 'serverDetails' | 'hasPermission'>;

/**
 * What keeps the soundboard from playing on a server, checked before sending
 * as the server checks it again: the server turned it off, the person or the
 * channel lacks Use soundboard, or the call does not let them speak (the AFK
 * room silences everyone). `call` is the call on that server, if any.
 */
export function soundboardRestriction(
  store: SoundboardStore,
  call: { channelId: string; permissionMuted: boolean } | null,
): SoundboardRestriction | null {
  if (store.serverDetails?.allowSoundboard === false) return 'soundboard.disabledByAdmin';
  const grantsServer = store.hasPermission(Permission.USE_SOUNDBOARD);
  if (!(call ? store.hasPermission(Permission.USE_SOUNDBOARD, call.channelId) : grantsServer)) {
    return call && grantsServer ? 'soundboard.noChannelPermission' : 'soundboard.noPermission';
  }
  if (call?.permissionMuted) {
    return call.channelId === afkChannelIdOf(store.serverDetails) ? 'afk.muted' : 'soundboard.noSpeakPermission';
  }
  return null;
}

/** Whether the server keeps the sounds played lately, for its members to hear and save again. */
export function showsRecentSounds(details: Pick<ServerDetails, 'recentSoundCacheEnabled' | 'protocol'> | null | undefined): boolean {
  return Boolean(details?.recentSoundCacheEnabled && details.protocol?.features.includes('recent-sounds'));
}

/** Whether a sound played only here, out of a call, joins that server's recent sounds as the ones played in calls do. */
export function recordsLocalPreview(store: SoundboardStore): boolean {
  return store.serverDetails?.allowSoundboard !== false && showsRecentSounds(store.serverDetails)
    && store.hasPermission(Permission.USE_SOUNDBOARD);
}

/** The soundboard limiter's ceiling when none was saved: levels go from 1 (most reduction) to 10. */
export const SOUNDBOARD_DEFAULT_LIMIT = 6;

/** Whether a saved ceiling is one of the limiter's levels, a whole number from 1 to 10. */
export function isSoundboardLimitLevel(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10;
}

/** Where a clip's intensity before the limit stands against the ceiling, as the limiter's meter tells it. */
export function soundboardIntensityState(intensity: number, limit: number): 'below' | 'near' | 'above' {
  return intensity > limit ? 'above' : intensity >= limit - 1 ? 'near' : 'below';
}
