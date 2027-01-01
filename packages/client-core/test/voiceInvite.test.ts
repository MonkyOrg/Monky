import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProtocolErrorCode, type ChannelSummary, type ServerDetails, type UserSummary } from '@monky/shared';
import {
  acceptsVoiceInvite, friendPlacesText, locateFriends, voiceInviteBlock, voiceInviteFailure,
  type VoiceInviteContext, type WhereaboutsSession,
} from '../src';

const invite = (overrides: Partial<VoiceInviteContext> = {}): VoiceInviteContext => ({
  isSelf: false, isBot: false, features: ['voice-invite'], myVoiceChannelId: 'room', afkChannelId: 'afk',
  isOnline: true, targetVoiceChannelIds: [], ...overrides,
});

test('someone online and out of voice can be called; whoever cannot be says why', () => {
  assert.equal(voiceInviteBlock(invite()), null);
  assert.equal(voiceInviteBlock(invite({ features: [] })), 'server');
  assert.equal(voiceInviteBlock(invite({ features: undefined })), 'server');
  assert.equal(voiceInviteBlock(invite({ myVoiceChannelId: null })), 'not-in-voice');
  assert.equal(voiceInviteBlock(invite({ myVoiceChannelId: 'afk' })), 'afk');
  assert.equal(voiceInviteBlock(invite({ isOnline: false })), 'offline');
  assert.equal(voiceInviteBlock(invite({ targetVoiceChannelIds: ['other'] })), 'in-voice');
});

test('calling is not offered for yourself, a bot or who is already with you', () => {
  assert.equal(voiceInviteBlock(invite({ isSelf: true })), 'hidden');
  assert.equal(voiceInviteBlock(invite({ isBot: true })), 'hidden');
  assert.equal(voiceInviteBlock(invite({ targetVoiceChannelIds: ['other', 'room'] })), 'hidden');
});

test('a refusal for insisting is told apart, and a call that lost its point is not shown', () => {
  assert.equal(voiceInviteFailure(ProtocolErrorCode.RATE_LIMITED), 'wait');
  assert.equal(voiceInviteFailure(undefined), 'unavailable');
  const received = { enabled: true, channelVisible: true, alreadyThere: false };
  assert.equal(acceptsVoiceInvite(received), true);
  assert.equal(acceptsVoiceInvite({ ...received, enabled: false }), false);
  assert.equal(acceptsVoiceInvite({ ...received, channelVisible: false }), false);
  assert.equal(acceptsVoiceInvite({ ...received, alreadyThere: true }), false);
});

const KEY = 'ab'.repeat(32);
const member = (overrides: Partial<UserSummary> = {}): UserSummary => ({
  id: 'bia', clientId: 'bia', sessionId: 'desk', nickname: 'Bia', status: 'ONLINE', joinedAt: 1, publicKey: KEY, ...overrides,
});

function connection(key: string, name: string, options: {
  members?: UserSummary[]; voiceIn?: string; visible?: Array<Pick<ChannelSummary, 'id' | 'name'>>; status?: 'CONNECTED' | 'RECONNECTING';
} = {}): WhereaboutsSession {
  const { members = [member()], voiceIn, visible = [{ id: 'room', name: 'Geral' }], status = 'CONNECTED' } = options;
  const channels: ChannelSummary[] = visible.map((channel, position) => ({
    ...channel, serverId: key, type: 'VOICE', position, createdAt: 1, botCommandsEnabled: false, isPrivate: false, allowedRoleIds: [],
  }));
  const serverDetails: ServerDetails = {
    id: key, name, createdAt: 1, maxUsers: 10, channels, members, voiceStates: {}, everyonePermissions: 0, myPermissions: 0,
  };
  return {
    key,
    client: { getStatus: () => status },
    serverStore: { serverDetails, getChannel: id => channels.find(channel => channel.id === id) },
    participants: {
      getSessionsOfUser: id => members.filter(user => user.id === id).map(user => ({
        user,
        ...(voiceIn ? { voiceState: {
          sessionId: 'desk', userId: id, channelId: voiceIn, isMuted: false, isDeafened: false, isSpeaking: false,
          isCameraOn: false, isScreenSharing: false, isSharingScreenAudio: false, serverMuted: false, serverDeafened: false,
        } } : {}),
      })) as ReturnType<WhereaboutsSession['participants']['getSessionsOfUser']>,
    },
  };
}

const placesOf = (...sessions: WhereaboutsSession[]) => locateFriends(new Set([KEY]), sessions).get(KEY) ?? [];

test('a friend in voice shows the channel first, then the servers they are on', () => {
  const places = placesOf(connection('a', 'Casa'), connection('b', 'Trabalho', { voiceIn: 'room' }));
  assert.deepEqual(places.map(place => [place.sessionKey, place.voice?.name ?? null]), [['b', 'Geral'], ['a', null]]);
  assert.equal(friendPlacesText(places), 'Em voz em Geral · Trabalho');
  assert.equal(friendPlacesText(placesOf(connection('a', 'Casa'))), 'No servidor Casa');
  assert.equal(friendPlacesText(placesOf(connection('a', 'Casa'), connection('b', 'Trabalho'))), 'No servidor Casa e em mais 1');
  assert.equal(friendPlacesText([]), null);
});

test('a channel this person cannot see is never named', () => {
  const places = placesOf(connection('a', 'Casa', { voiceIn: 'secret' }));
  assert.equal(places[0].voice, null);
  assert.equal(friendPlacesText(places), 'No servidor Casa');
});

test('who is offline, a bot, a stranger or on a dropped connection is nowhere', () => {
  assert.deepEqual(placesOf(connection('a', 'Casa', { members: [member({ status: 'DISCONNECTED' })] })), []);
  assert.deepEqual(placesOf(connection('a', 'Casa', { members: [member({ isBot: true })] })), []);
  assert.deepEqual(placesOf(connection('a', 'Casa', { members: [member({ publicKey: 'cd'.repeat(32) })] })), []);
  assert.deepEqual(placesOf(connection('a', 'Casa', { status: 'RECONNECTING' })), []);
});
