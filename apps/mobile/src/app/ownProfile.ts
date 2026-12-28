import { customStatusSchema } from '@monky/shared';
import { EventBus, type PresenceSettings } from '@monky/client-core';
import { keyValueStorage, readJson, writeJson } from '../platform/storage';

const AVATAR_KEY = 'monky_avatar';
const PRESENCE_KEY = 'monky_presence';

const ONLINE: PresenceSettings = { appearOffline: false, brb: false, customStatusActive: false, customStatus: null };

/** When the person's own picture or presence changes, wherever it came from. */
export const ownProfileEvents = new EventBus<{ changed: void }>();

/** The person's own picture as a data URL (the 512 px PNG the servers keep), or null. */
export function ownAvatar(): string | null {
  const stored = keyValueStorage.getItem(AVATAR_KEY);
  return stored?.startsWith('data:image/') ? stored : null;
}

export function keepOwnAvatar(avatar: string | null): void {
  if (avatar) keyValueStorage.setItem(AVATAR_KEY, avatar);
  else keyValueStorage.removeItem(AVATAR_KEY);
  ownProfileEvents.emit('changed');
}

/** The presence kept on this phone; anything unreadable is plain online. */
export function ownPresence(): PresenceSettings {
  const stored = readJson(PRESENCE_KEY);
  if (typeof stored !== 'object' || stored === null) return ONLINE;
  const custom = 'customStatus' in stored ? customStatusSchema.safeParse(stored.customStatus) : null;
  return {
    appearOffline: 'appearOffline' in stored && stored.appearOffline === true,
    brb: 'brb' in stored && stored.brb === true,
    customStatusActive: 'customStatusActive' in stored && stored.customStatusActive === true,
    customStatus: custom?.success ? custom.data : null,
  };
}

export function keepOwnPresence(next: PresenceSettings): void {
  writeJson(PRESENCE_KEY, next);
  ownProfileEvents.emit('changed');
}
