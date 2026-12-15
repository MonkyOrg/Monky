import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MessageType, Permission,
  type AuthSuccessPayload, type ChannelSummary, type ChatMessage, type UserSummary, type VoiceParticipantState,
} from '@monky/shared';
import {
  ChatStore, EventBus, ParticipantManager, ServerStore, bindServerSessionState,
  type ParticipantEvents, type ProtocolClientEvents, type ServerStoreEvents, type ChatEvents,
} from '../src';

const me: UserSummary = { id: 'me', clientId: 'me', sessionId: 'phone', nickname: 'Ana', status: 'ONLINE', joinedAt: 1 };
const friend: UserSummary = { id: 'friend', clientId: 'friend', sessionId: 'desk', nickname: 'Bia', status: 'ONLINE', joinedAt: 1 };
const general: ChannelSummary = {
  id: 'general', serverId: 'server', name: 'geral', type: 'TEXT', position: 0, createdAt: 1,
  botCommandsEnabled: false, isPrivate: false, allowedRoleIds: [],
};

function session() {
  const events = new EventBus<ProtocolClientEvents>();
  const bus = new EventBus<ServerStoreEvents & ChatEvents & ParticipantEvents>();
  const stores = { server: new ServerStore({ bus }), chat: new ChatStore(bus), participants: new ParticipantManager(bus) };
  const sent: Array<[string, unknown]> = [];
  const noticed: Array<{ id: string; mention: boolean }> = [];
  let viewing = false;
  const unbind = bindServerSessionState(events, {
    send: (...[type, payload]) => { sent.push([type, payload]); },
    isLocalVoiceLeaveAcknowledgement: () => false,
  }, stores, {
    isViewing: () => viewing,
    noticed: (message, notice) => noticed.push({ id: message.id, mention: notice.mention }),
  });
  const signedIn: AuthSuccessPayload = {
    server: {
      id: 'server', name: 'Casa', createdAt: 1, maxUsers: 10, channels: [general], members: [me, friend], voiceStates: {},
      everyonePermissions: Permission.VIEW_CHANNEL | Permission.READ_MESSAGES | Permission.SEND_MESSAGES,
      myPermissions: Permission.VIEW_CHANNEL | Permission.READ_MESSAGES | Permission.SEND_MESSAGES,
    },
    currentUser: me,
    voiceRestrictions: { serverMuted: false, serverDeafened: false },
  };
  events.emit('network.connected', signedIn);
  return { events, stores, sent, noticed, unbind, view: (value: boolean) => { viewing = value; } };
}

function message(id: string, userId: string, content: string): ChatMessage {
  return { id, channelId: 'general', userId, userNickname: userId, content, createdAt: 1 };
}

test('a connection fills its own session: channels, members and the conversation', () => {
  const s = session();
  assert.equal(s.stores.server.serverDetails?.name, 'Casa');
  assert.equal(s.stores.participants.get('desk')?.user.nickname, 'Bia');
  s.events.emit(`message.${MessageType.CHAT_MESSAGE}`, message('m1', 'friend', 'oi'));
  assert.deepEqual(s.stores.chat.getMessages('general').map(entry => entry.id), ['m1']);
  assert.equal(s.stores.chat.hasUnread('general'), true);
  s.unbind();
  s.events.emit(`message.${MessageType.CHAT_MESSAGE}`, message('m2', 'friend', 'depois'));
  assert.equal(s.stores.chat.getMessages('general').length, 1, 'an unbound session hears nothing more');
});

test('a mention on screen is read at once; one off screen keeps its badge', () => {
  const s = session();
  s.events.emit(`message.${MessageType.CHAT_MESSAGE}`, message('m1', 'friend', '@Ana olha isso'));
  assert.equal(s.stores.chat.hasMention('general'), true);
  assert.deepEqual(s.noticed, [{ id: 'm1', mention: true }]);
  s.view(true);
  s.events.emit(`message.${MessageType.CHAT_MESSAGE}`, message('m2', 'friend', '@Ana de novo'));
  assert.deepEqual(s.sent, [[MessageType.CHAT_MENTIONS_READ, { channelId: 'general' }]]);
  s.events.emit(`message.${MessageType.CHAT_MESSAGE}`, message('m3', 'me', 'minha'));
  assert.equal(s.noticed.length, 2, 'own messages call no attention');
});

test('who is in each voice room follows the server', () => {
  const s = session();
  const voiceState: VoiceParticipantState = {
    sessionId: 'desk', userId: 'friend', channelId: 'room', isMuted: false, isDeafened: false, isSpeaking: false,
    isCameraOn: false, isScreenSharing: false, isSharingScreenAudio: false, serverMuted: false, serverDeafened: false,
  };
  s.events.emit(`message.${MessageType.VOICE_USER_JOINED}`, { sessionId: 'desk', userId: 'friend', channelId: 'room', voiceState });
  assert.equal(s.stores.participants.getInVoiceChannel('room').length, 1);
  s.events.emit(`message.${MessageType.VOICE_USER_LEFT}`, { sessionId: 'desk', userId: 'friend', channelId: 'room' });
  assert.equal(s.stores.participants.getInVoiceChannel('room').length, 0);
});
