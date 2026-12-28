import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import {
  LIMITS, MIN_CLIENT_PROTOCOL, MessageType, PROTOCOL_FEATURES, PROTOCOL_VERSION, ProtocolErrorCode, type ServerMessage,
} from '@monky/shared';
import type { SignedInSession } from './infrastructure/websocket/ClientSession';
import { VoiceAttentionHandler } from './infrastructure/websocket/voice/VoiceAttentionHandler';
import { createFixture, identity, record, records, text } from './testFixtures/bots';

/** Sessions, calls and a clock the test moves by hand. */
function harness() {
  const sessions: SignedInSession[] = [];
  const names = new Map<WebSocket, string>();
  const channelOf = new Map<string, string>();
  const sent: Array<{ to: string; message: ServerMessage }> = [];
  const errors: Array<{ to: string; code: ProtocolErrorCode; requestId?: string }> = [];
  let clock = 1_000;
  const handler = new VoiceAttentionHandler({
    voiceChannelOf: (sessionId) => channelOf.get(sessionId) ?? null,
    sessionsOfUser: (userId) => sessions.filter(session => session.user.id === userId),
    send: (ws, message) => sent.push({ to: names.get(ws) ?? '?', message }),
    sendError: (ws, code, _message, requestId) => errors.push({ to: names.get(ws) ?? '?', code, requestId }),
  }, () => clock);
  const add = (name: string, userId: string, options: { channel?: string | null; features?: string[]; off?: boolean; bot?: boolean } = {}) => {
    const ws: unknown = Object.create(WebSocket.prototype);
    assert.ok(ws instanceof WebSocket);
    names.set(ws, name);
    const session: SignedInSession = {
      ws, ip: '127.0.0.1', lastSeenAt: 0, messageQueue: Promise.resolve(), sessionId: `${name}-session`,
      isBot: options.bot, voiceAttentionOff: options.off,
      protocol: { version: PROTOCOL_VERSION, minimumVersion: MIN_CLIENT_PROTOCOL, features: options.features ?? ['voice-attention'] },
      user: { id: userId, clientId: userId, nickname: name, status: 'ONLINE', joinedAt: 1 },
    };
    sessions.push(session);
    const channel = options.channel === undefined ? 'voice-1' : options.channel;
    if (channel) channelOf.set(`${name}-session`, channel);
    return session;
  };
  const to = (name: string, type: MessageType) => sent.filter(entry => entry.to === name && entry.message.type === type);
  return { handler, add, to, errors, channelOf, advance: (ms: number) => { clock += ms; } };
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
