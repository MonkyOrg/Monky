import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import {
  LIMITS, MIN_CLIENT_PROTOCOL, MessageType, PROTOCOL_FEATURES, PROTOCOL_VERSION, ProtocolErrorCode, type ServerMessage,
} from '@monky/shared';
import type { SignedInSession } from './infrastructure/websocket/ClientSession';
import { VoiceAttentionHandler, type VoiceAttentionHost } from './infrastructure/websocket/voice/VoiceAttentionHandler';
import { VoiceInviteHandler } from './infrastructure/websocket/voice/VoiceInviteHandler';
import { createFixture, identity, record, records, text } from './testFixtures/bots';

/** Sessions, calls and a clock the test moves by hand. */
function harness(defaultFeatures = ['voice-attention']) {
  const sessions: SignedInSession[] = [];
  const names = new Map<WebSocket, string>();
  const channelOf = new Map<string, string>();
  const sent: Array<{ to: string; message: ServerMessage }> = [];
  const errors: Array<{ to: string; code: ProtocolErrorCode; requestId?: string }> = [];
  let clock = 1_000;
  const host: VoiceAttentionHost = {
    voiceChannelOf: (sessionId) => channelOf.get(sessionId) ?? null,
    sessionsOfUser: (userId) => sessions.filter(session => session.user.id === userId),
    send: (ws, message) => sent.push({ to: names.get(ws) ?? '?', message }),
    sendError: (ws, code, _message, requestId) => errors.push({ to: names.get(ws) ?? '?', code, requestId }),
  };
  const now = () => clock;
  const handler = new VoiceAttentionHandler(host, now);
  const add = (name: string, userId: string, options: { channel?: string | null; features?: string[]; off?: boolean; bot?: boolean } = {}) => {
    const ws: unknown = Object.create(WebSocket.prototype);
    assert.ok(ws instanceof WebSocket);
    names.set(ws, name);
    const session: SignedInSession = {
      ws, ip: '127.0.0.1', lastSeenAt: 0, messageQueue: Promise.resolve(), sessionId: `${name}-session`,
      isBot: options.bot, voiceAttentionOff: options.off,
      protocol: { version: PROTOCOL_VERSION, minimumVersion: MIN_CLIENT_PROTOCOL, features: options.features ?? defaultFeatures },
      user: { id: userId, clientId: userId, nickname: name, status: 'ONLINE', joinedAt: 1 },
    };
    sessions.push(session);
    const channel = options.channel === undefined ? 'voice-1' : options.channel;
    if (channel) channelOf.set(`${name}-session`, channel);
    return session;
  };
  const to = (name: string, type: MessageType) => sent.filter(entry => entry.to === name && entry.message.type === type);
  return { handler, host, now, sessions, sent, add, to, errors, channelOf, advance: (ms: number) => { clock += ms; } };
}

test('a call reaches only the devices of the person in the caller\'s voice channel', () => {
  const h = harness();
  const caller = h.add('caller', 'user-a');
  h.add('desktop', 'user-b');
  h.add('phone', 'user-b', { channel: null });
  h.add('elsewhere', 'user-b', { channel: 'voice-2' });

  h.handler.callAttention(caller, 'user-b', 'req-1');
  const [reply] = h.to('caller', MessageType.VOICE_ATTENTION_SENT);
  assert.equal(reply.message.requestId, 'req-1');
  assert.deepEqual(reply.message.payload, { outcome: 'delivered' });
  assert.deepEqual(h.to('desktop', MessageType.VOICE_ATTENTION_RECEIVED).map(entry => entry.message.payload),
    [{ fromUserId: 'user-a', nickname: 'caller', channelId: 'voice-1' }]);
  assert.equal(h.to('phone', MessageType.VOICE_ATTENTION_RECEIVED).length, 0, 'a device outside the call is not called');
  assert.equal(h.to('elsewhere', MessageType.VOICE_ATTENTION_RECEIVED).length, 0, 'a device in another call is not called');
});

test('nobody reachable in the same call is refused the same way', () => {
  const h = harness();
  const caller = h.add('caller', 'user-a');
  h.add('away', 'user-b', { channel: 'voice-2' });
  h.add('legacy', 'user-c', { features: [] });
  h.add('bot', 'user-d', { bot: true });
  const outside = h.add('outside', 'user-e', { channel: null });
  h.add('target', 'user-f');

  for (const target of ['user-b', 'user-c', 'user-d', 'user-a', 'nobody']) h.handler.callAttention(caller, target);
  h.handler.callAttention(outside, 'user-f');
  assert.deepEqual(h.errors.map(error => error.code), Array(6).fill(ProtocolErrorCode.PERMISSION_DENIED));
  assert.equal(h.to('target', MessageType.VOICE_ATTENTION_RECEIVED).length, 0, 'a caller outside any call reaches no one');
});

test('a person who turned the calls off is not called, and the caller is told', () => {
  const h = harness();
  const caller = h.add('caller', 'user-a');
  h.add('off', 'user-b', { off: true });

  h.handler.callAttention(caller, 'user-b');
  assert.deepEqual(h.to('caller', MessageType.VOICE_ATTENTION_SENT)[0].message.payload, { outcome: 'disabled' });
  assert.equal(h.to('off', MessageType.VOICE_ATTENTION_RECEIVED).length, 0);

  // A second device in the same call that still receives them is called alone.
  h.add('on', 'user-b');
  h.handler.callAttention(caller, 'user-b');
  assert.deepEqual(h.to('caller', MessageType.VOICE_ATTENTION_SENT)[1].message.payload, { outcome: 'delivered' });
  assert.equal(h.to('on', MessageType.VOICE_ATTENTION_RECEIVED).length, 1);
  assert.equal(h.to('off', MessageType.VOICE_ATTENTION_RECEIVED).length, 0);
});

test('the same caller waits before calling the same person again', () => {
  const h = harness();
  const caller = h.add('caller', 'user-a');
  h.add('target', 'user-b');
  h.add('other', 'user-c');

  h.handler.callAttention(caller, 'user-b');
  h.handler.callAttention(caller, 'user-b', 'again');
  assert.deepEqual(h.errors, [{ to: 'caller', code: ProtocolErrorCode.RATE_LIMITED, requestId: 'again' }]);
  h.handler.callAttention(caller, 'user-c');
  assert.equal(h.to('other', MessageType.VOICE_ATTENTION_RECEIVED).length, 1, 'another person can still be called');

  h.advance(LIMITS.VOICE_ATTENTION_COOLDOWN_MS - 1);
  h.handler.callAttention(caller, 'user-b');
  assert.equal(h.errors.length, 2);
  h.advance(1);
  h.handler.callAttention(caller, 'user-b');
  assert.equal(h.to('target', MessageType.VOICE_ATTENTION_RECEIVED).length, 2);
});

test('the WebSocket server relays the call and follows each device\'s preference', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const caller = await f.human('Caller');
  const target = await f.human('Target');
  const muted = await f.human('Muted', identity(), undefined, false, PROTOCOL_VERSION, undefined, undefined, undefined, true);
  const legacy = await f.human('Legacy', identity(), undefined, false, PROTOCOL_VERSION, {
    minimumVersion: MIN_CLIENT_PROTOCOL, features: PROTOCOL_FEATURES.filter(feature => feature !== 'voice-attention'),
  });
  const room = text(records(record(caller.auth.payload.server).channels).find(channel => channel.type === 'VOICE')?.id);

  await caller.peer.error(MessageType.VOICE_ATTENTION_SEND, { targetUserId: target.id }, ProtocolErrorCode.PERMISSION_DENIED);
  for (const user of [caller, target, muted, legacy]) {
    assert.equal((await user.peer.request(MessageType.VOICE_JOIN, { channelId: room })).type, MessageType.VOICE_USER_JOINED);
  }

  const start = target.peer.messages.length;
  const sent = await caller.peer.request(MessageType.VOICE_ATTENTION_SEND, { targetUserId: target.id });
  assert.deepEqual([sent.type, sent.payload], [MessageType.VOICE_ATTENTION_SENT, { outcome: 'delivered' }]);
  const received = await target.peer.wait(message => message.type === MessageType.VOICE_ATTENTION_RECEIVED, start);
  assert.deepEqual(received.payload, { fromUserId: caller.id, nickname: 'Caller', channelId: room });

  // Turned off when signing in, or later while connected.
  assert.deepEqual((await caller.peer.request(MessageType.VOICE_ATTENTION_SEND, { targetUserId: muted.id })).payload,
    { outcome: 'disabled' });
  target.peer.send(MessageType.VOICE_ATTENTION_PREFERENCE, { enabled: false });
  await target.peer.barrier();
  assert.deepEqual((await caller.peer.request(MessageType.VOICE_ATTENTION_SEND, { targetUserId: target.id })).payload,
    { outcome: 'disabled' });
  await target.peer.error(MessageType.VOICE_ATTENTION_PREFERENCE, { enabled: 'no' }, ProtocolErrorCode.BAD_REQUEST);

  // An app without the feature neither calls nor is called.
  await legacy.peer.error(MessageType.VOICE_ATTENTION_SEND, { targetUserId: caller.id }, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  await caller.peer.error(MessageType.VOICE_ATTENTION_SEND, { targetUserId: legacy.id }, ProtocolErrorCode.PERMISSION_DENIED);
});

/** The same sessions, answered by the invitation handler. Everyone may see every room unless a test says otherwise. */
function inviteHarness() {
  const h = harness(['voice-invite']);
  const noAccess = new Set<string>();
  let afkChannelId: string | null = null;
  let whileChecking: (() => void) | undefined;
  const handler = new VoiceInviteHandler({
    ...h.host,
    channels: {
      getAfkChannelId: async () => afkChannelId,
      canUserAccessChannel: async (userId) => { whileChecking?.(); return !noAccess.has(userId); },
    },
    isCurrentSession: (session) => h.sessions.some(candidate => candidate === session),
  }, h.now);
  return {
    ...h, handler, noAccess,
    setAfk: (channelId: string) => { afkChannelId = channelId; },
    duringChecks: (action: () => void) => { whileChecking = action; },
  };
}

test('an invitation reaches every device of someone who is in no voice channel', async () => {
  const h = inviteHarness();
  const caller = h.add('caller', 'user-a');
  h.add('desktop', 'user-b', { channel: null });
  h.add('phone', 'user-b', { channel: null });
  h.add('quiet', 'user-b', { channel: null, off: true });

  await h.handler.invite(caller, 'user-b', 'req-1');
  const [reply] = h.to('caller', MessageType.VOICE_INVITE_SENT);
  assert.equal(reply.message.requestId, 'req-1');
  assert.deepEqual(reply.message.payload, { outcome: 'delivered' });
  for (const device of ['desktop', 'phone']) {
    assert.deepEqual(h.to(device, MessageType.VOICE_INVITE_RECEIVED).map(entry => entry.message.payload),
      [{ fromUserId: 'user-a', nickname: 'caller', channelId: 'voice-1' }], device);
  }
  assert.equal(h.to('quiet', MessageType.VOICE_INVITE_RECEIVED).length, 0, 'a device with the calls off stays quiet');
});

test('whoever cannot be invited is refused the same way, whatever the reason', async () => {
  const h = inviteHarness();
  const caller = h.add('caller', 'user-a');
  h.add('busy', 'user-b', { channel: 'voice-2' });
  h.add('busy-phone', 'user-b', { channel: null });
  h.add('bot', 'user-c', { channel: null, bot: true });
  h.add('legacy', 'user-d', { channel: null, features: ['voice-attention'] });
  h.add('hidden', 'user-e', { channel: null }).invisible = true;
  h.add('barred', 'user-f', { channel: null });
  h.noAccess.add('user-f');
  h.add('free', 'user-g', { channel: null });
  const outside = h.add('outside', 'user-h', { channel: null });

  for (const target of ['user-b', 'user-c', 'user-d', 'user-e', 'user-f', 'user-a', 'nobody']) await h.handler.invite(caller, target);
  await h.handler.invite(outside, 'user-g');
  h.setAfk('voice-1');
  await h.handler.invite(caller, 'user-g');
  assert.deepEqual(h.errors.map(error => error.code), Array(9).fill(ProtocolErrorCode.PERMISSION_DENIED));
  assert.equal(h.sent.length, 0, 'nobody hears of a refused invitation');
});

test('an invitation follows what changed while access was being checked', async () => {
  const h = inviteHarness();
  const caller = h.add('caller', 'user-a');
  const target = h.add('target', 'user-b', { channel: null });

  h.duringChecks(() => h.channelOf.set('caller-session', 'voice-2'));
  await h.handler.invite(caller, 'user-b');
  assert.equal(h.errors.length, 1, 'the room that was checked is no longer the caller\'s');

  h.duringChecks(() => { h.channelOf.set('caller-session', 'voice-2'); h.channelOf.set('target-session', 'voice-3'); });
  await h.handler.invite(caller, 'user-b');
  assert.equal(h.errors.length, 2, 'the person joined another call meanwhile');

  h.channelOf.delete('target-session');
  h.duringChecks(() => h.sessions.splice(h.sessions.indexOf(caller), 1));
  await h.handler.invite(caller, target.user.id);
  assert.equal(h.errors.length, 2, 'a connection that ended gets no answer');
  assert.equal(h.sent.length, 0);
});

test('invitations respect the preference and the wait between the same two people', async () => {
  const h = inviteHarness();
  const caller = h.add('caller', 'user-a');
  const target = h.add('target', 'user-b', { channel: null, off: true });

  await h.handler.invite(caller, 'user-b');
  assert.deepEqual(h.to('caller', MessageType.VOICE_INVITE_SENT)[0].message.payload, { outcome: 'disabled' });
  target.voiceAttentionOff = false;
  await h.handler.invite(caller, 'user-b');
  await h.handler.invite(caller, 'user-b', 'again');
  assert.deepEqual(h.errors, [{ to: 'caller', code: ProtocolErrorCode.RATE_LIMITED, requestId: 'again' }]);
  h.advance(LIMITS.VOICE_INVITE_COOLDOWN_MS);
  await h.handler.invite(caller, 'user-b');
  assert.equal(h.to('target', MessageType.VOICE_INVITE_RECEIVED).length, 2);
});

test('the WebSocket server invites someone online to the caller\'s voice channel', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const caller = await f.human('Caller');
  const target = await f.human('Target');
  const legacy = await f.human('Legacy', identity(), undefined, false, PROTOCOL_VERSION, {
    minimumVersion: MIN_CLIENT_PROTOCOL, features: PROTOCOL_FEATURES.filter(feature => feature !== 'voice-invite'),
  });
  const room = text(records(record(caller.auth.payload.server).channels).find(channel => channel.type === 'VOICE')?.id);

  await caller.peer.error(MessageType.VOICE_INVITE_SEND, { targetUserId: target.id }, ProtocolErrorCode.PERMISSION_DENIED);
  await caller.peer.request(MessageType.VOICE_JOIN, { channelId: room });
  const start = target.peer.messages.length;
  const sent = await caller.peer.request(MessageType.VOICE_INVITE_SEND, { targetUserId: target.id });
  assert.deepEqual([sent.type, sent.payload], [MessageType.VOICE_INVITE_SENT, { outcome: 'delivered' }]);
  const received = await target.peer.wait(message => message.type === MessageType.VOICE_INVITE_RECEIVED, start);
  assert.deepEqual(received.payload, { fromUserId: caller.id, nickname: 'Caller', channelId: room });

  await caller.peer.error(MessageType.VOICE_INVITE_SEND, { targetUserId: 7 }, ProtocolErrorCode.BAD_REQUEST);
  await legacy.peer.error(MessageType.VOICE_INVITE_SEND, { targetUserId: target.id }, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  await caller.peer.error(MessageType.VOICE_INVITE_SEND, { targetUserId: legacy.id }, ProtocolErrorCode.PERMISSION_DENIED);
  await target.peer.request(MessageType.VOICE_JOIN, { channelId: room });
  await caller.peer.error(MessageType.VOICE_INVITE_SEND, { targetUserId: target.id }, ProtocolErrorCode.PERMISSION_DENIED);
});

test('everyone who sees a voice channel is told how long its call has been going', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const first = await f.human('First');
  const second = await f.human('Second');
  const legacy = await f.human('Legacy', identity(), undefined, false, PROTOCOL_VERSION, {
    minimumVersion: MIN_CLIENT_PROTOCOL, features: PROTOCOL_FEATURES.filter(feature => feature !== 'voice-call-time'),
  });
  const room = text(records(record(first.auth.payload.server).channels).find(channel => channel.type === 'VOICE')?.id);
  const elapsed = (message: { payload: unknown }) => record(record(message.payload).voiceState).callElapsedMs;
  const joined = (message: { type: string }) => message.type === MessageType.VOICE_USER_JOINED;

  const [seen, seenByLegacy] = [second.peer.messages.length, legacy.peer.messages.length];
  assert.equal(typeof elapsed(await first.peer.request(MessageType.VOICE_JOIN, { channelId: room })), 'number');
  assert.equal(typeof elapsed(await second.peer.wait(joined, seen)), 'number', 'someone outside the call sees its time too');
  assert.equal(elapsed(await legacy.peer.wait(joined, seenByLegacy)), undefined, 'an app that never asked for it gets the old message');

  const late = await f.human('Late');
  const [state] = Object.values(record(record(late.auth.payload.server).voiceStates));
  assert.equal(typeof record(state).callElapsedMs, 'number', 'whoever connects later finds the call already running');
});
