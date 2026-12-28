import { createServerInviteLink, type ServerInvite } from '@monky/shared';
import type { NetworkClient } from './NetworkClient';
import { appEvents } from './EventBus';
import { connectionStore } from '../stores/connectionStore';
import { getLanguage } from '../i18n';

/**
 * A link to the server `client` is connected to, as this app reaches it, that
 * opens `target` once inside. It never carries the password: who already has
 * the server goes straight in, and anyone else is asked for it on entry.
 */
export function serverLink(client: NetworkClient, name: string | undefined, target: Pick<ServerInvite, 'eventId' | 'channelId'>): string {
  const address = new URL(client.getHttpBaseUrl());
  const host = address.hostname;
  const port = Number(address.port || (address.protocol === 'https:' ? 443 : 80));
  // The key this app pinned for the server, so whoever follows the link signs in bound to it (#821).
  const serverKey = connectionStore.serverKeyExpectation({ host, port }).pinned;
  return createServerInviteLink({
    v: 1, host, port, name, ...target,
    ...(serverKey ? { serverKey } : {}), ...(address.protocol === 'https:' ? { tls: true } : {}),
  }, getLanguage());
}

let channelRequest: { sessionKey: string; channelId: string } | null = null;

/** Asks the server view to open a channel a link pointed at, once that server is on screen. */
export function requestChannelOpen(sessionKey: string, channelId: string): void {
  channelRequest = { sessionKey, channelId };
  appEvents.emit('navigation.channel_requested');
}

/**
 * The channel a link asked for on this server, handed over once. A request
 * belongs to the navigation that made it: another server on screen drops it,
 * so it never surfaces on a later visit.
 */
export function takeChannelRequest(sessionKey: string): string | null {
  const request = channelRequest;
  channelRequest = null;
  return request?.sessionKey === sessionKey ? request.channelId : null;
}
