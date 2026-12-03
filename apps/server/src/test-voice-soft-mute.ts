import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import {
  MIN_CLIENT_PROTOCOL, MessageType, PROTOCOL_FEATURES, PROTOCOL_VERSION, ProtocolErrorCode,
  type ServerMessage, type VoiceParticipantState,
} from '@monky/shared';
import type { SignedInSession } from './infrastructure/websocket/ClientSession';
import { VoiceSoftMuteHandler } from './infrastructure/websocket/voice/VoiceSoftMuteHandler';
import { createFixture, identity, record, records, text } from './testFixtures/bots';

/** Sessions, their calls and the rooms the moderator can see. */
function harness() {
  const sessions: SignedInSession[] = [];
  const names = new Map<WebSocket, string>();
  const states = new Map<string, VoiceParticipantState>();
  const hidden = new Set<string>();
  const sent: Array<{ to: string; message: ServerMessage }> = [];
  const errors: Array<{ to: string; code: ProtocolErrorCode; requestId?: string }> = [];
  const handler = new VoiceSoftMuteHandler({
    signaling: { getVoiceState: (sessionId) => states.get(sessionId) },
    channels: { canUserAccessChannel: async (_userId, channelId) => !hidden.has(channelId) },
    sessionsOfUser: (userId) => sessions.filter(session => session.user.id === userId),
    isCurrentSession: () => true,
    send: (ws, message) => sent.push({ to: names.get(ws) ?? '?', message }),
    sendError: (ws, code, _message, requestId) => errors.push({ to: names.get(ws) ?? '?', code, requestId }),
  });
  const add = (name: string, userId: string, options: { channel?: string | null; muted?: boolean; features?: string[]; bot?: boolean } = {}) => {
    const ws: unknown = Object.create(WebSocket.prototype);
    assert.ok(ws instanceof WebSocket);
    names.set(ws, name);
    const sessionId = `${name}-session`;
    const session: SignedInSession = {
      ws, ip: '127.0.0.1', lastSeenAt: 0, messageQueue: Promise.resolve(), sessionId, isBot: options.bot,
      protocol: { version: PROTOCOL_VERSION, minimumVersion: MIN_CLIENT_PROTOCOL, features: options.features ?? ['voice-soft-mute'] },
      user: { id: userId, clientId: userId, nickname: name, status: 'ONLINE', joinedAt: 1 },
    };
    sessions.push(session);
    const channelId = options.channel === undefined ? 'voice-1' : options.channel;
    if (channelId) {
      states.set(sessionId, {
        sessionId, userId, channelId, isMuted: options.muted ?? false, isDeafened: false,
        isSpeaking: false, isCameraOn: false, isScreenSharing: false, isSharingScreenAudio: false, serverMuted: false, serverDeafened: false,
      });
    }
    return session;
  };
  const to = (name: string, type: MessageType) => sent.filter(entry => entry.to === name && entry.message.type === type);
  return { handler, add, to, errors, hidden };
}

test('the devices of the person in a call are asked to mute, and the moderator is answered', async () => {
  const h = harness();
  const moderator = h.add('moderator', 'mod', { channel: null });
  h.add('desktop', 'user-b');
  h.add('phone', 'user-b', { channel: 'voice-2' });
  h.add('tablet', 'user-b', { muted: true });
  h.add('away', 'user-b', { channel: null });

  await h.handler.softMute(moderator, 'user-b', 'req-1');
  const [reply] = h.to('moderator', MessageType.ADMIN_SOFT_MUTE_RESULT);
  assert.deepEqual([reply.message.requestId, reply.message.payload], ['req-1', { outcome: 'muted' }]);
  assert.deepEqual(h.to('desktop', MessageType.VOICE_SOFT_MUTED).map(entry => entry.message.payload),
    [{ fromUserId: 'mod', nickname: 'moderator', channelId: 'voice-1' }], 'the moderator does not need to be in the call');
  assert.equal(h.to('phone', MessageType.VOICE_SOFT_MUTED).length, 1, 'every room the moderator sees');
  assert.equal(h.to('tablet', MessageType.VOICE_SOFT_MUTED).length, 0, 'a device already muted is left alone');
  assert.equal(h.to('away', MessageType.VOICE_SOFT_MUTED).length, 0, 'a device outside any call is not asked');
});

test('a person already muted everywhere is reported as such', async () => {
  const h = harness();
  const moderator = h.add('moderator', 'mod');
  h.add('muted', 'user-b', { muted: true });

  await h.handler.softMute(moderator, 'user-b');
  assert.deepEqual(h.to('moderator', MessageType.ADMIN_SOFT_MUTE_RESULT)[0].message.payload, { outcome: 'already-muted' });
  assert.equal(h.to('muted', MessageType.VOICE_SOFT_MUTED).length, 0);
});

test('nobody reachable is refused the same way, private rooms included', async () => {
  const h = harness();
  const moderator = h.add('moderator', 'mod');
  h.add('away', 'user-b', { channel: null });
  h.add('legacy', 'user-c', { features: [] });
  h.add('bot', 'user-d', { bot: true });
  h.add('private', 'user-e', { channel: 'secret' });
  h.hidden.add('secret');

  for (const target of ['user-b', 'user-c', 'user-d', 'user-e', 'mod', 'nobody']) await h.handler.softMute(moderator, target);
  assert.deepEqual(h.errors.map(error => error.code), Array(6).fill(ProtocolErrorCode.PERMISSION_DENIED));
  assert.equal(h.to('private', MessageType.VOICE_SOFT_MUTED).length, 0, 'a room the moderator cannot see stays out of reach');
});

test('the WebSocket server relays the mute only with Mute Members and the feature', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Owner');
  const target = await f.human('Target');
  const member = await f.human('Member');
  const legacy = await f.human('Legacy', identity(), undefined, false, PROTOCOL_VERSION, {
    minimumVersion: MIN_CLIENT_PROTOCOL, features: PROTOCOL_FEATURES.filter(feature => feature !== 'voice-soft-mute'),
  });
  const room = text(records(record(owner.auth.payload.server).channels).find(channel => channel.type === 'VOICE')?.id);

  await owner.peer.error(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: target.id }, ProtocolErrorCode.PERMISSION_DENIED);
  for (const user of [target, member, legacy]) {
    assert.equal((await user.peer.request(MessageType.VOICE_JOIN, { channelId: room })).type, MessageType.VOICE_USER_JOINED);
  }
  await member.peer.error(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: target.id }, ProtocolErrorCode.PERMISSION_DENIED);
  await owner.peer.error(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: 42 }, ProtocolErrorCode.BAD_REQUEST);

  const start = target.peer.messages.length;
  const result = await owner.peer.request(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: target.id });
  assert.deepEqual([result.type, result.payload], [MessageType.ADMIN_SOFT_MUTE_RESULT, { outcome: 'muted' }]);
  const muted = await target.peer.wait(message => message.type === MessageType.VOICE_SOFT_MUTED, start);
  assert.deepEqual(muted.payload, { fromUserId: owner.id, nickname: 'Owner', channelId: room });

  // The person's own mute: the server holds no restriction, and they may turn it back on.
  await target.peer.request(MessageType.VOICE_STATE_UPDATE, { isMuted: true });
  assert.deepEqual((await owner.peer.request(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: target.id })).payload,
    { outcome: 'already-muted' });
  const restrictions = await owner.peer.request(MessageType.ADMIN_GET_VOICE_RESTRICTIONS, { targetUserId: target.id });
  assert.equal(record(restrictions.payload).serverMuted, false);
  await target.peer.request(MessageType.VOICE_STATE_UPDATE, { isMuted: false });
  assert.deepEqual((await owner.peer.request(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: target.id })).payload,
    { outcome: 'muted' });

  // An app without the feature neither mutes nor is asked to.
  await legacy.peer.error(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: target.id }, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  await owner.peer.error(MessageType.ADMIN_SOFT_MUTE_USER, { targetUserId: legacy.id }, ProtocolErrorCode.PERMISSION_DENIED);
});
