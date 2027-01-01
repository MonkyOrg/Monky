import { normalizePublicKeyHex, type UserSummary } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { coreText } from '../i18n/text';
import type { ParticipantManager } from '../state/ParticipantManager';
import type { ServerStore } from '../state/ServerStore';

/** What the search needs from one of the app's server connections. */
export interface WhereaboutsSession {
  readonly key: string;
  readonly client: Pick<ProtocolClient, 'getStatus'>;
  readonly serverStore: Pick<ServerStore, 'serverDetails' | 'getChannel'>;
  readonly participants: Pick<ParticipantManager, 'getSessionsOfUser'>;
}

/** One server a friend is on, and the voice channel they are in there. */
export interface FriendPlace {
  sessionKey: string;
  serverName: string;
  voice: { channelId: string; name: string } | null;
}

function identityOf(user: UserSummary): string | null {
  if (user.isBot || !user.publicKey || user.status === 'DISCONNECTED') return null;
  try {
    return normalizePublicKeyHex(user.publicKey);
  } catch {
    return null;
  }
}

/**
 * Where each friend is, among the servers both are connected to, voice channels
 * first. It only reads what each server already shows this person: servers send
 * nobody the members of a voice channel they cannot see, and list who appears
 * offline as disconnected, so neither ends up here.
 */
export function locateFriends(publicKeys: ReadonlySet<string>, sessions: readonly WhereaboutsSession[]): Map<string, FriendPlace[]> {
  const places = new Map<string, FriendPlace[]>();
  if (publicKeys.size === 0) return places;
  for (const { key, client, serverStore, participants } of sessions) {
    const details = serverStore.serverDetails;
    if (!details || client.getStatus() !== 'CONNECTED') continue;
    for (const member of details.members) {
      const friend = identityOf(member);
      if (!friend || !publicKeys.has(friend)) continue;
      const found = places.get(friend) ?? [];
      if (found.some(place => place.sessionKey === key)) continue;
      const channel = participants.getSessionsOfUser(member.id)
        .flatMap(participant => participant.voiceState ? [serverStore.getChannel(participant.voiceState.channelId)] : [])
        .find(candidate => candidate !== undefined);
      const place: FriendPlace = {
        sessionKey: key, serverName: details.name, voice: channel ? { channelId: channel.id, name: channel.name } : null,
      };
      if (place.voice) found.unshift(place);
      else found.push(place);
      places.set(friend, found);
    }
  }
  return places;
}
/** "Em voz em Geral · Meu servidor", "No servidor Meu servidor" or, on several, "Em Meu servidor e mais 2". */
export function friendPlacesText(places: readonly FriendPlace[]): string | null {
  const [first, ...others] = places;
  if (!first) return null;
  if (first.voice) return coreText('friends.inVoice', { channel: first.voice.name, server: first.serverName });
  return others.length > 0
    ? coreText('friends.onServers', { server: first.serverName, count: others.length })
    : coreText('friends.onServer', { server: first.serverName });
}