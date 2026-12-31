import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MessageType, Permission, CHAT_TYPING_TTL_MS, CHAT_TYPING_INTERVAL_MS,
  type AuthSuccessPayload, type ChannelSummary, type ChatMessage, type UserSummary, type VoiceParticipantState,
} from '@monky/shared';
import {
  ChatStore, ChannelTypingSender, ChannelTypingStore, channelTypingText, EventBus, ParticipantManager, ServerStore, bindServerSessionState, listScreenViewers,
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

test('typing is throttled, stops on empty input and expires after inactivity without transmitting text', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const sent: unknown[] = [];
  let available = true;
  const sender = new ChannelTypingSender({ send: (...[type, payload]) => { sent.push({ type, payload }); } }, 'general', () => available);
  sender.input(true);
  sender.input(true);
  assert.deepEqual(sent, [{ type: MessageType.CHAT_TYPING, payload: { channelId: 'general', typing: true } }]);
  t.mock.timers.tick(CHAT_TYPING_INTERVAL_MS);
  sender.input(true);
  assert.equal(sent.length, 2);
  t.mock.timers.tick(CHAT_TYPING_INTERVAL_MS * 2);
  assert.deepEqual(sent.at(-1), { type: MessageType.CHAT_TYPING, payload: { channelId: 'general', typing: false } });
  sender.input(true);
  sender.input(false);
  assert.equal(sent.length, 5);
  sender.input(true);
  available = false;
  sender.stop();
  t.mock.timers.tick(CHAT_TYPING_TTL_MS);
  assert.equal(sent.length, 6, 'disconnect clears the timer without sending to a new session');
  sender.input(true);
  assert.equal(sent.length, 6, 'unsupported or blocked channels send nothing');
});

test('typing is deduplicated by person, renewed per device and bounded by its lifetime', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const typing = new ChannelTypingStore(() => {});
  const event = { channelId: 'general', userId: 'friend', sessionId: 'desk', typing: true };
  typing.update(event);
  typing.update({ ...event, sessionId: 'phone' });
  assert.deepEqual(typing.users('general'), ['friend']);
  typing.update({ ...event, typing: false });
  assert.deepEqual(typing.users('general'), ['friend'], 'another device is still typing');
  t.mock.timers.tick(CHAT_TYPING_TTL_MS - 1);
  typing.update({ ...event, sessionId: 'phone' });
  t.mock.timers.tick(1);
  assert.deepEqual(typing.users('general'), ['friend'], 'renewing cancels the old expiry');
  t.mock.timers.tick(CHAT_TYPING_TTL_MS);
  assert.deepEqual(typing.users('general'), []);
  typing.update(event);
  typing.update({ ...event, channelId: 'other' });
  typing.update({ ...event, typing: false });
  assert.deepEqual(typing.users('other'), ['friend'], 'a late stop from the old channel cannot clear the new one');
  typing.clearChannel('other');
  assert.deepEqual(typing.users('other'), []);
  typing.update(event);
  typing.clear();
  t.mock.timers.tick(CHAT_TYPING_TTL_MS);
  assert.deepEqual(typing.users('general'), []);
  assert.equal(channelTypingText([]), '');
  assert.match(channelTypingText(['Ana', 'Bia']), /Ana.*Bia/);
  assert.match(channelTypingText(['Ana', 'Bia', 'Cris', 'Dani']), /2/);
});

test('files not sent yet stay with their channel until it is lost or the server is left', () => {
  class Files { public cleared = 0; public clear() { this.cleared++; } }
  class Post extends Files { public title = ''; }
  const { stores: { chat }, unbind } = session();
  const files = chat.unsentFilesOf('general', Files);
  assert.equal(chat.unsentFilesOf('general', Files), files, 'coming back finds the same files');
  const post = chat.unsentFilesOf('forum', Post);
  assert.notEqual(post, files);
  chat.revokeChannel('general');
  assert.deepEqual([files.cleared, post.cleared], [1, 0], 'only the lost channel lets its files go');
  chat.clear();
  assert.deepEqual([files.cleared, post.cleared], [2, 1]);
  assert.equal(chat.unsentFilesOf('general', Files), files, 'a view still on screen keeps using what it has');
  unbind();
});

test('typing follows channel access, messages, devices and session lifecycle', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = session();
  const server = s.stores.server.serverDetails;
  assert.ok(server);
  server.protocol = { version: 42, minimumVersion: 35, features: ['channel-typing'] };
  const event = { channelId: 'general', userId: 'friend', sessionId: 'desk', typing: true };
  const emit = (payload = event) => s.events.emit(`message.${MessageType.CHAT_TYPING}`, payload);
  emit();
  assert.deepEqual(s.stores.chat.typing.users('general'), ['friend']);
  emit({ ...event, userId: 'me' });
  assert.deepEqual(s.stores.chat.typing.users('general'), ['friend']);
  s.events.emit(`message.${MessageType.CHAT_MESSAGE}`, message('typing-message', 'friend', 'sent'));
  assert.deepEqual(s.stores.chat.typing.users('general'), []);
  emit();
  s.events.emit(`message.${MessageType.USER_CONNECTION_STATE}`, { userId: 'friend', nickname: 'Bia', sessionId: 'desk', status: 'reconnecting' });
  assert.deepEqual(s.stores.chat.typing.users('general'), []);
  emit();
  s.stores.chat.revokeChannel('general');
  assert.deepEqual(s.stores.chat.typing.users('general'), []);
  emit();
  s.events.emit('network.status', 'DISCONNECTED');
  assert.deepEqual(s.stores.chat.typing.users('general'), []);
  server.protocol.features = [];
  emit();
  assert.deepEqual(s.stores.chat.typing.users('general'), []);
  s.unbind();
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

test('who watches a screen: this person first, the others by name, nobody twice', () => {
  const names: Record<string, string> = { me: 'Zeca', a: 'Bruno', b: 'Ana' };
  assert.deepEqual(listScreenViewers(['a', 'me', 'b', 'a'], 'me', id => names[id]).map(viewer => viewer.name), ['Zeca', 'Ana', 'Bruno']);
});

test('the call time counts from when the call began, on this clock, and ends with the call', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const s = session();
  const state = (callElapsedMs?: number): VoiceParticipantState => ({
    sessionId: 'desk', userId: 'friend', channelId: 'room', isMuted: false, isDeafened: false, isSpeaking: false,
    isCameraOn: false, isScreenSharing: false, isSharingScreenAudio: false, serverMuted: false, serverDeafened: false,
    ...(callElapsedMs === undefined ? {} : { callElapsedMs }),
  });
  const { participants } = s.stores;
  participants.updateVoiceState(state(60_000));
  assert.equal(participants.callStartedAt('room'), 940_000);
  t.mock.timers.tick(30_000);
  participants.updateVoiceState(state());
  assert.equal(participants.callStartedAt('room'), 940_000, 'muting does not restart the count');
  participants.updateVoiceState(state(90_200));
  assert.equal(participants.callStartedAt('room'), 940_000, 'network delay does not make the count jump');
  participants.removeVoiceState('desk');
  assert.equal(participants.callStartedAt('room'), undefined);
  participants.updateVoiceState(state(0));
  assert.equal(participants.callStartedAt('room'), 1_030_000, 'the next call starts from zero');
  s.unbind();
});
