import { useEffect, useReducer } from 'react';
import { createServerInviteLink, type CommunitySnapshot } from '@monky/shared';
import { getLanguage } from '../i18n';
import { keyValueStorage } from '../platform/storage';
import { monky, type MobileSession } from './monky';

/**
 * The events, live actions, polls and forms of a server as its community feed
 * keeps them: the screen draws again with every snapshot, and asks for one when
 * none arrived yet.
 */
export function useCommunity(session: MobileSession | undefined): CommunitySnapshot | null {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!session) return undefined;
    const stop = session.community.subscribe(() => redraw());
    if (!session.community.snapshot) void session.community.load();
    return () => { stop(); };
  }, [session]);
  return session?.community.snapshot ?? null;
}

/**
 * A link to this server, as this phone reaches it, that opens an event or a channel once inside, as
 * the desktop copies it: never with the password, and with the key this phone pinned (#821).
 */
export function serverLink(session: MobileSession, target: { eventId: string } | { channelId: string }): string {
  const { host, port, secure } = session.address;
  const serverKey = monky.findServer(session.address)?.serverKey;
  return createServerInviteLink({
    v: 1, host, port, name: session.stores.server.serverDetails?.name, ...target,
    ...(serverKey ? { serverKey } : {}), ...(secure ? { tls: true as const } : {}),
  }, getLanguage());
}

/** Banners of live items the person closed, per server and account, as the desktop keeps them. */
export function hiddenActivity(session: MobileSession): { has(key: string): boolean; hide(key: string): void } {
  const storageKey = JSON.stringify(['monky-hidden-activity', session.stores.server.serverDetails?.id, session.stores.server.currentUser?.id]);
  let hidden: string[] = [];
  try {
    const stored: unknown = JSON.parse(keyValueStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(stored)) hidden = stored.filter((value): value is string => typeof value === 'string').slice(-500);
  } catch {
    hidden = [];
  }
  return {
    has: key => hidden.includes(key),
    hide: key => {
      hidden = [...hidden.filter(entry => entry !== key), key].slice(-500);
      keyValueStorage.setItem(storageKey, JSON.stringify(hidden));
    },
  };
}
