import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import {
  MessageType, PROTOCOL_VERSION, MIN_CLIENT_PROTOCOL, ProtocolErrorCode,
  type AuthConnectPayload, type ClientMessage, type ProtocolMessage, type ServerChallengeBinding, type SignChallengeResult, type HostServerStatus,
} from '@monky/shared';
import { NetworkClient, ProtocolRequestError, type ConnectionStatus, type NetworkDisconnectedPayload, type ServerShutdownNotice } from '../src/renderer/core/NetworkClient';
import { appEvents } from '../src/renderer/core/EventBus';
import { setForegroundContext, setSessionEventRouter } from '../src/renderer/core/sessionRouting';
import { translateProtocolError } from '../src/renderer/i18n/protocolErrors';
import { t } from '../src/renderer/i18n';
import { connectionStore } from '../src/renderer/stores/connectionStore';
import { setServerTransport } from '../src/renderer/utils/serverAddress';
import { SecureServerRequiredError } from '../src/renderer/utils/secureServer';

const identity = { clientId: 'fixture-client', publicKey: 'fixture-public-key' };
const NONCE = 'ab'.repeat(32);

function authPayload(message: ClientMessage | undefined): AuthConnectPayload {
  if (message?.type !== MessageType.AUTH_CONNECT) throw new Error(`Expected AUTH_CONNECT, got ${message?.type}`);
  return message.payload;
}

function fixture(context: TestContext) {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 100_000 });
  // The middle of the reconnect spread, so each retry lands exactly on its step.
  const random = context.mock.method(Math, 'random', () => 0.5);
  const sockets: Socket[] = [];
  class Socket {
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    static failConstruction = false;
    readyState = 0;
    onopen: ((event: Event) => void) | null = null;
    onclose: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    sent: ClientMessage[] = [];
    respondToPing = true;
    constructor(readonly url: string) {
      if (Socket.failConstruction) throw new Error('Fixture socket constructor failed');
      sockets.push(this);
    }
    send(data: string) {
      assert.equal(this.readyState, Socket.OPEN);
      const message: ClientMessage = JSON.parse(data);
      this.sent.push(message);
      if (message.type === MessageType.PING && this.respondToPing) {
        this.receive({ type: MessageType.PONG, payload: {} });
      }
    }
    open() {
      this.readyState = Socket.OPEN;
      this.onopen?.(new Event('open'));
    }
    close() {
      this.readyState = Socket.CLOSED;
      queueMicrotask(() => this.onclose?.(new Event('close')));
    }
    drop() {
      this.readyState = Socket.CLOSED;
      this.onclose?.(new Event('close'));
    }
    receive(message: ProtocolMessage) {
      this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
    }
    auth(type = MessageType.AUTH_SUCCESS,
      payload: Record<string, unknown> = type === MessageType.AUTH_CHALLENGE ? { nonce: NONCE } : {}) {
      const request = this.sent.find(message => message.type === MessageType.AUTH_CONNECT);
      assert.ok(request?.requestId);
      this.receive({ type, requestId: request.requestId, payload });
    }
  }
  const api: {
    signChallenge: (nonce: string, binding?: ServerChallengeBinding) => Promise<SignChallengeResult>;
    hostServerStatus?: () => Promise<HostServerStatus>;
  } = { signChallenge: async () => ({ signature: 'fixture-signature' }) };
  const browser = Object.assign(new EventTarget(), { api });
  const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Socket });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  const client = new NetworkClient();
  const statuses: ConnectionStatus[] = [];
  const offStatus = appEvents.on('network.status', status => statuses.push(status));
  const lastSocket = () => {
    const socket = sockets.at(-1);
    assert.ok(socket);
    return socket;
  };
  context.after(() => {
    offStatus();
    client.dispose();
    if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const connect = () => client.connect('fixture.test', 46332, identity, 'Fixture');
  const connected = async () => {
    const pending = connect();
    lastSocket().open();
    lastSocket().auth();
    await pending;
    statuses.length = 0;
  };
  return { client, browser, Socket, sockets, statuses, lastSocket, connect, connected, random };
}

test('initial connection failure rejects without creating an automatic reconnect loop', async context => {
  const f = fixture(context);
  const failed = assert.rejects(f.connect());
  f.lastSocket().drop();
  await failed;
  context.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(f.client.getStatus(), 'DISCONNECTED');
  assert.equal(f.sockets.length, 1);
});

test('guests refuse a legacy challenge before signing, and send their temporary flag only with negotiated membership', async context => {
  const f = fixture(context);
  let signatures = 0;
  f.browser.api.signChallenge = async () => { signatures++; return { signature: 'guest-proof' }; };
  const pending = assert.rejects(f.client.connect('fixture.test', 46332, { ...identity, guest: true }, 'Guest'),
    (error: unknown) => error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  const socket = f.lastSocket();
  socket.open();
  assert.equal(authPayload(socket.sent[0]).guest, true);
  socket.auth(MessageType.AUTH_CHALLENGE, { nonce: NONCE });
  await pending;
  assert.equal(signatures, 0, 'an older server must never create a permanent record for a guest');
  assert.equal(socket.sent.filter(m => m.type === MessageType.AUTH_CHALLENGE_RESPONSE).length, 0);
});

for (const type of [MessageType.IDENTITY_BANNED, MessageType.IDENTITY_SESSION_DISCONNECTED]) {
  test(`${type} immediately disconnects and never schedules automatic reconnection`, async context => {
    const f = fixture(context);
    await f.connected();
    const notices: ServerShutdownNotice[] = [];
    const off = appEvents.on('network.server_shutdown', notice => notices.push(notice));
    context.after(off);
    f.lastSocket().receive({ type, payload: type === MessageType.IDENTITY_BANNED ? { expiresAt: null } : { sessionId: 'current' } });
    assert.equal(f.client.getStatus(), 'DISCONNECTED');
    context.mock.timers.tick(120_000);
    await setImmediate();
    assert.equal(f.sockets.length, 1);
    assert.equal(notices.length, 1);
    assert.ok(notices[0].reason?.includes(t(type === MessageType.IDENTITY_BANNED ? 'identity.banned' : 'identity.sessionDisconnected')));
    await f.connected();
    assert.equal(f.sockets.length, 2, 'a later user-directed connection is still possible');
  });
}

for (const serverProtocolVersion of [24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34]) {
  test(`the current protocol never falls back to incompatible server protocol ${serverProtocolVersion}`, async context => {
    const f = fixture(context);
    const pending = assert.rejects(f.connect());
    const socket = f.lastSocket();
    socket.open();
    const request = socket.sent[0];
    assert.equal(authPayload(request).protocolVersion, PROTOCOL_VERSION);
    assert.equal(authPayload(request).protocolOffer?.minimumVersion, 35);
    socket.receive({ type: MessageType.SERVER_ERROR, requestId: request.requestId,
      payload: { code: 'PROTOCOL_VERSION_UNSUPPORTED', serverProtocolVersion } });
    await pending;
    assert.equal(socket.sent.filter(message => message.type === MessageType.AUTH_CONNECT).length, 1);
    assert.equal(f.client.getStatus(), 'DISCONNECTED');
    assert.equal(f.sockets.length, 1);
  });
}

test('current clients advertise negotiated human-client features to compatible servers', async context => {
  const f = fixture(context);
  const pending = f.connect();
  const socket = f.lastSocket();
  socket.open();
  const initial = socket.sent[0];
  for (const feature of ['server-community', 'forums', 'message-search', 'recent-sounds', 'dm-relay']) {
    assert.ok(authPayload(initial).protocolOffer?.features.includes(feature));
  }
  socket.receive({ type: MessageType.AUTH_SUCCESS, requestId: initial.requestId, payload: {} });
  await pending;
  assert.equal(f.client.getStatus(), 'CONNECTED');
});

test('a current client never retries below the security floor', async context => {
  const f = fixture(context);
  const pending = assert.rejects(f.connect());
  const socket = f.lastSocket();
  socket.open();
  socket.receive({ type: MessageType.SERVER_ERROR, requestId: socket.sent[0].requestId,
    payload: { code: 'PROTOCOL_VERSION_UNSUPPORTED', serverProtocolVersion: MIN_CLIENT_PROTOCOL - 1 } });
  await pending;
  assert.equal(socket.sent.filter(message => message.type === MessageType.AUTH_CONNECT).length, 1);
});

test('only the original client recognizes correlated local voice leave acknowledgements', async context => {
  const f = fixture(context);
  await f.connected();
  const payload = { channelId: 'room', userId: 'self', sessionId: 'self:device' };
  const received: unknown[] = [];
  const failures: unknown[] = [];
  const other = new NetworkClient();
  const offLeft = appEvents.on(`message.${MessageType.VOICE_USER_LEFT}`, value => received.push(value));
  const offError = appEvents.on(`message.${MessageType.SERVER_ERROR}`, value => failures.push(value));
  context.after(() => { offLeft(); offError(); other.dispose(); });
  f.client.send(MessageType.VOICE_LEAVE, { channelId: 'room' });
  const requestId = f.lastSocket().sent.at(-1)?.requestId;
  assert.ok(requestId);
  f.client.send(MessageType.VOICE_JOIN, { channelId: 'room' });
  f.lastSocket().receive({ type: MessageType.VOICE_USER_LEFT, requestId, payload });
  const acknowledgement = received.at(-1);
  assert.equal(f.client.isLocalVoiceLeaveAcknowledgement(acknowledgement), true);
  assert.equal(other.isLocalVoiceLeaveAcknowledgement(acknowledgement), false);
  assert.equal(f.client.isLocalVoiceLeaveAcknowledgement(payload), false);
  assert.equal(f.client.isLocalVoiceLeaveAcknowledgement(structuredClone(acknowledgement)), false);
  for (const message of [
    { type: MessageType.VOICE_USER_LEFT, payload },
    { type: MessageType.VOICE_USER_LEFT, requestId: 'unsolicited-removal', payload },
    { type: MessageType.VOICE_USER_LEFT, requestId, payload: { ...payload, channelId: 'other-room' } },
  ]) {
    f.lastSocket().receive(message);
    assert.equal(f.client.isLocalVoiceLeaveAcknowledgement(received.at(-1)), false);
  }
  f.lastSocket().receive({ type: MessageType.VOICE_USER_LEFT, requestId, payload });
  assert.equal(f.client.isLocalVoiceLeaveAcknowledgement(received.at(-1)), true, 'a duplicate echo still belongs to the old leave');
  f.lastSocket().receive({ type: MessageType.SERVER_ERROR, requestId, payload: { message: 'Leave rejected' } });
  assert.equal(failures.length, 1, 'recognizing acknowledgements must not suppress server errors');
  f.lastSocket().drop();
  assert.equal(f.client.isLocalVoiceLeaveAcknowledgement(acknowledgement), false, 'socket retirement clears acknowledgement ownership');
});

test('voice leave correlation retains a bounded set of sent requests', async context => {
  const f = fixture(context);
  await f.connected();
  for (let index = 0; index < 300; index++) {
    f.client.send(MessageType.VOICE_LEAVE, { channelId: 'room' }, `leave-${index}`);
  }
  assert.equal(f.client['localVoiceLeaves'].size, 256);
  assert.equal(f.client['localVoiceLeaves'].has('leave-0'), false);
  assert.equal(f.client['localVoiceLeaves'].get('leave-299'), 'room');
  f.client.disconnect();
  assert.equal(f.client['localVoiceLeaves'].size, 0);
});

test('failed TCP and authentication attempts keep retrying until the server recovers', async context => {
  const f = fixture(context);
  await f.connected();
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  assert.equal(f.sockets.length, 2);
  f.lastSocket().drop();
  await setImmediate();
  context.mock.timers.tick(2000);
  assert.equal(f.sockets.length, 3);
  f.lastSocket().open();
  f.lastSocket().auth(MessageType.AUTH_FAILED);
  await setImmediate();
  context.mock.timers.tick(3000);
  assert.equal(f.sockets.length, 4);
  f.lastSocket().open();
  f.lastSocket().auth();
  await setImmediate();
  assert.equal(f.client.getStatus(), 'CONNECTED');
  assert.equal(f.client['reconnectAttempt'], 0);
  assert.equal(f.statuses.includes('DISCONNECTED'), false);
  assert.equal(f.statuses.includes('CONNECTING'), false);
});

test('clients a restarting server drops together come back spread around each step of the ladder', async context => {
  const f = fixture(context);
  await f.connected();
  const delays: number[] = [];
  const off = appEvents.on('network.reconnecting', ({ delay }) => { delays.push(delay); });
  context.after(off);

  f.random.mock.mockImplementation(() => 0);
  f.lastSocket().drop();
  context.mock.timers.tick(499);
  assert.equal(f.sockets.length, 1);
  context.mock.timers.tick(1);
  assert.equal(f.sockets.length, 2, 'the earliest retry comes at half the first step');

  f.random.mock.mockImplementation(() => 0.999);
  f.lastSocket().drop();
  await setImmediate();
  context.mock.timers.tick(2997);
  assert.equal(f.sockets.length, 2);
  context.mock.timers.tick(1);
  assert.equal(f.sockets.length, 3, 'the latest at one and a half of the next one');
  assert.deepEqual(delays, [500, 2998]);
});

test('after an identity import, reconnecting claims the new key the challenge is signed with', async context => {
  const f = fixture(context);
  await f.connected();
  const claimed = () => authPayload(f.lastSocket().sent.find(message => message.type === MessageType.AUTH_CONNECT)).publicKey;
  assert.equal(claimed(), identity.publicKey);
  f.client.adoptIdentity({ clientId: 'imported-client', publicKey: 'imported-public-key' });
  assert.equal(f.client.getStatus(), 'CONNECTED', 'The open session is left as it is');
  assert.equal(f.sockets.length, 1);
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  f.lastSocket().open();
  assert.equal(claimed(), 'imported-public-key', 'The old key would fail the challenge on every attempt');
  f.lastSocket().auth();
  await setImmediate();
  assert.equal(f.client.getStatus(), 'CONNECTED');
});

test('dial and authentication timeouts both advance the reconnect ladder', async context => {
  const f = fixture(context);
  await f.connected();
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  const dial = f.lastSocket();
  context.mock.timers.tick(12_000);
  await setImmediate();
  assert.equal(dial.readyState, f.Socket.CLOSED);
  context.mock.timers.tick(2000);
  assert.equal(f.sockets.length, 3);
  f.lastSocket().open();
  context.mock.timers.tick(15_000);
  await setImmediate();
  context.mock.timers.tick(3000);
  assert.equal(f.sockets.length, 4);
  f.lastSocket().open();
  f.lastSocket().auth();
  await setImmediate();
  assert.equal(f.client.getStatus(), 'CONNECTED');
});

test('importing a permanent identity clears the temporary flag used for subsequent connections', async context => {
  const f = fixture(context);
  const pending = f.client.connect('fixture.test', 46332, { ...identity, guest: true }, 'Guest');
  f.lastSocket().open();
  f.lastSocket().auth();
  await pending;
  f.client.adoptIdentity({ clientId: 'permanent', publicKey: 'permanent-public-key' });
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  f.lastSocket().open();
  const payload = authPayload(f.lastSocket().sent.find(message => message.type === MessageType.AUTH_CONNECT));
  assert.equal(payload.publicKey, 'permanent-public-key');
  assert.equal(payload.guest, undefined, 'A permanent key must not rejoin as a guest');
});

test('an owner link sends its claim only with the sign-in it is accepted for, and a refused one is explained', async context => {
  const f = fixture(context);
  const claim = 'ab'.repeat(16);
  const forget = connectionStore.expectOwnerClaim({ host: 'fixture.test', port: 46332 }, claim);
  const refused = assert.rejects(f.connect(), (error: unknown) => error instanceof ProtocolRequestError
    && error.code === ProtocolErrorCode.OWNER_CLAIM_INVALID && error.message === t('identity.ownerClaimInvalid'));
  f.lastSocket().open();
  assert.equal(authPayload(f.lastSocket().sent.find(message => message.type === MessageType.AUTH_CONNECT)).ownerClaim, claim);
  f.lastSocket().auth(MessageType.AUTH_FAILED, { code: ProtocolErrorCode.OWNER_CLAIM_INVALID, message: 'servidor' });
  await refused;

  const pending = f.connect();
  f.lastSocket().open();
  f.lastSocket().auth();
  await pending;
  forget();
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  f.lastSocket().open();
  assert.equal(authPayload(f.lastSocket().sent.find(message => message.type === MessageType.AUTH_CONNECT)).ownerClaim, undefined,
    'Once the link was accepted, reconnections never carry the claim again');
});

test('a constructor failure during recovery does not strand the retained session', async context => {
  const f = fixture(context);
  await f.connected();
  f.Socket.failConstruction = true;
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(f.client.getStatus(), 'RECONNECTING');
  f.Socket.failConstruction = false;
  context.mock.timers.tick(2000);
  assert.equal(f.sockets.length, 2);
  f.lastSocket().open();
  f.lastSocket().auth();
  await setImmediate();
  assert.equal(f.client.getStatus(), 'CONNECTED');
});

test('manual disconnect cancels pending dial/auth, emits once and cannot reconnect later', async context => {
  for (const open of [false, true]) {
    await context.test(open ? 'authenticating' : 'dialling', async nested => {
      const f = fixture(nested);
      let departures = 0;
      const off = appEvents.on('network.disconnected', () => { departures++; });
      nested.after(off);
      const cancelled = assert.rejects(f.connect(), { name: 'AbortError' });
      if (open) f.lastSocket().open();
      f.client.disconnect();
      f.client.disconnect();
      await cancelled;
      f.browser.dispatchEvent(new Event('online'));
      nested.mock.timers.tick(60_000);
      await setImmediate();
      assert.equal(f.client.getStatus(), 'DISCONNECTED');
      assert.equal(f.sockets.length, 1);
      assert.equal(departures, 1);
      assert.equal(f.client['pendingAuth'], null);
      assert.equal(f.client['pendingConnect'], null);
    });
  }
});

test('the online event replaces a stalled recovery without an obsolete retry replacing the new socket', async context => {
  const f = fixture(context);
  await f.connected();
  f.lastSocket().drop();
  context.mock.timers.tick(1000);
  const stalled = f.lastSocket();
  stalled.open();
  const staleClose = stalled.onclose;
  f.browser.dispatchEvent(new Event('online'));
  assert.equal(f.sockets.length, 3);
  f.lastSocket().open();
  f.lastSocket().auth();
  staleClose?.(new Event('close'));
  await setImmediate();
  for (let tick = 0; tick < 12; tick++) context.mock.timers.tick(5000);
  await setImmediate();
  assert.equal(f.sockets.length, 3);
  assert.equal(f.client.getStatus(), 'CONNECTED');
});

test('callbacks from a retired socket cannot affect the session during reconnect backoff', async context => {
  const f = fixture(context);
  await f.connected();
  const oldClose = f.lastSocket().onclose;
  const oldMessage = f.lastSocket().onmessage;
  let messages = 0;
  const off = appEvents.on(`message.${MessageType.VOICE_USER_LEFT}`, () => { messages++; });
  context.after(off);
  f.lastSocket().drop();
  oldClose?.(new Event('close'));
  oldMessage?.(new MessageEvent('message', {
    data: JSON.stringify({ type: MessageType.VOICE_USER_LEFT, payload: { channelId: 'room', sessionId: 'self' } }),
  }));
  assert.equal(f.client['reconnectAttempt'], 1);
  assert.equal(messages, 0);
  context.mock.timers.tick(1000);
  assert.equal(f.sockets.length, 2);
});

test('late challenge signatures and failures cannot affect a replacement connection', async context => {
  for (const fail of [false, true]) {
    await context.test(fail ? 'failed signature' : 'successful signature', async nested => {
      const f = fixture(nested);
      let resolveSignature!: (value: SignChallengeResult) => void;
      let rejectSignature!: (error: Error) => void;
      f.browser.api.signChallenge = () => new Promise((resolve, reject) => {
        resolveSignature = resolve;
        rejectSignature = reject;
      });
      const first = assert.rejects(f.connect(), { name: 'AbortError' });
      f.lastSocket().open();
      f.lastSocket().auth(MessageType.AUTH_CHALLENGE);
      const replacement = f.connect();
      await first;
      f.lastSocket().open();
      f.lastSocket().auth();
      await replacement;
      if (fail) rejectSignature(new Error('Obsolete signing failed'));
      else resolveSignature({ signature: 'obsolete-signature' });
      await setImmediate();
      assert.equal(f.client.getStatus(), 'CONNECTED');
      assert.equal(f.lastSocket().sent.some(message => message.type === MessageType.AUTH_CHALLENGE_RESPONSE), false);
    });
  }
});

test('requests fail immediately offline and outstanding requests are rejected when the socket drops', async context => {
  const f = fixture(context);
  await assert.rejects(f.client.sendRequest(MessageType.SFU_GET_PRODUCERS, { channelId: 'room' }));
  assert.equal(f.client['pendingRequests'].size, 0);
  await f.connected();
  const pending = assert.rejects(f.client.sendRequest(MessageType.SFU_GET_PRODUCERS, { channelId: 'room' }));
  f.lastSocket().drop();
  await pending;
  assert.equal(f.client['pendingRequests'].size, 0);
  await assert.rejects(f.client.sendRequest(MessageType.SFU_GET_PRODUCERS, { channelId: 'room' }));
  assert.equal(f.client['pendingRequests'].size, 0);
});

test('a synchronous socket send failure does not leave a request or timeout behind', async context => {
  const f = fixture(context);
  await f.connected();
  f.lastSocket().send = () => { throw new Error('Fixture socket send failed'); };
  await assert.rejects(f.client.sendRequest(MessageType.SFU_GET_PRODUCERS, { channelId: 'room' }), /socket send failed/);
  assert.equal(f.client['pendingRequests'].size, 0);
});

// The soundboard follows its own SOUNDBOARD_PLAY to the moment the relayed copy
// is audible: bus listeners start playing the reply, and the requester then
// finds that playback by the very payload object it resolves with.
test('a reply that settles a request reaches bus listeners first, as the same payload', async context => {
  const f = fixture(context);
  await f.connected();
  const relayed: unknown[] = [];
  context.after(appEvents.on(`message.${MessageType.SOUNDBOARD_PLAYED}`, payload => relayed.push(payload)));
  const sound = { channelId: 'room', soundName: 'Fixture', audioBase64: '' };
  const reply = f.client.sendRequest(MessageType.SOUNDBOARD_PLAY, sound, undefined, 60_000);
  const request = f.lastSocket().sent.at(-1);
  assert.ok(request && request.type === MessageType.SOUNDBOARD_PLAY);
  f.lastSocket().receive({ type: MessageType.SOUNDBOARD_PLAYED, requestId: request.requestId, payload: { channelId: 'room', userId: 'self' } });
  assert.equal(relayed.length, 1, 'The relayed clip is dispatched before the requester resumes');
  assert.equal(await reply, relayed[0]);

  const refused = f.client.sendRequest(MessageType.SOUNDBOARD_PLAY, sound);
  const second = f.lastSocket().sent.at(-1);
  f.lastSocket().receive({ type: MessageType.SERVER_ERROR, requestId: second?.requestId,
    payload: { code: ProtocolErrorCode.PERMISSION_DENIED, message: 'Sem permissão' } });
  await assert.rejects(refused, (error: unknown) => error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.PERMISSION_DENIED);
  assert.equal(relayed.length, 1, 'A refusal is not mistaken for a relayed clip');
  assert.equal(f.client['pendingRequests'].size, 0);
});

test('a half-open socket is retired by heartbeat and an explicit leave cancels scheduled recovery', async context => {
  const f = fixture(context);
  await f.connected();
  f.lastSocket().respondToPing = false;
  context.mock.timers.tick(15_000);
  assert.equal(f.client.getStatus(), 'RECONNECTING');
  assert.equal(f.lastSocket().readyState, f.Socket.CLOSED);
  assert.equal(f.lastSocket().onmessage, null);
  f.client.disconnect();
  context.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(f.sockets.length, 1);
  assert.equal(f.client.getStatus(), 'DISCONNECTED');
});

test('leaving from a reconnect notification cannot schedule a timer after teardown', async context => {
  const f = fixture(context);
  await f.connected();
  const off = appEvents.on('network.reconnecting', () => f.client.disconnect());
  context.after(off);
  f.lastSocket().drop();
  context.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(f.client.getStatus(), 'DISCONNECTED');
  assert.equal(f.sockets.length, 1);
  assert.equal(f.client['reconnectTimeout'], null);
});

test('a disconnection tells whether the server or this client ended the session', async context => {
  const cases: Array<[string, (f: ReturnType<typeof fixture>) => void, NetworkDisconnectedPayload['cause']]> = [
    ['restart notice', f => f.lastSocket().receive({ type: MessageType.SERVER_SHUTDOWN, payload: { reasonCode: 'stopped' } }), 'server'],
    ['malformed notice', f => f.lastSocket().receive({ type: MessageType.SERVER_SHUTDOWN, payload: { reasonCode: 'unknown' } }), 'server'],
    ['explicit leave', f => f.client.disconnect(), 'local'],
    ['session disposal', f => f.client.dispose(), 'local'],
  ];
  for (const [label, end, cause] of cases) {
    await context.test(label, async nested => {
      const f = fixture(nested);
      await f.connected();
      const departures: NetworkDisconnectedPayload[] = [];
      const off = appEvents.on('network.disconnected', payload => departures.push(payload));
      nested.after(off);
      end(f);
      f.client.disconnect();
      assert.deepEqual(departures, [{ cause }]);
      assert.equal(f.client.getStatus(), 'DISCONNECTED');
    });
  }
});

// The automatic connection stops trying a server that refused it for good and
// keeps retrying one that failed for a reason that may pass: it tells them
// apart by the code, while the person still reads the message shown so far.
test('a refused sign-in rejects with its protocol code and the same message', async context => {
  const cases: Array<[string, MessageType, object, ProtocolErrorCode, string]> = [
    ['wrong password', MessageType.SERVER_ERROR,
      { code: ProtocolErrorCode.AUTH_INVALID_PASSWORD, message: 'Senha do servidor incorreta.' },
      ProtocolErrorCode.AUTH_INVALID_PASSWORD,
      translateProtocolError(ProtocolErrorCode.AUTH_INVALID_PASSWORD, 'Senha do servidor incorreta.')],
    ['identity refused', MessageType.AUTH_FAILED,
      { code: ProtocolErrorCode.UNAUTHORIZED, message: 'Esta identidade não corresponde ao membro registrado.' },
      ProtocolErrorCode.UNAUTHORIZED, 'Esta identidade não corresponde ao membro registrado.'],
    ['refusal without a code', MessageType.AUTH_FAILED, { message: 'Falha na autenticação' },
      ProtocolErrorCode.UNAUTHORIZED, 'Falha na autenticação'],
  ];
  for (const [label, type, payload, code, message] of cases) {
    await context.test(label, async nested => {
      const f = fixture(nested);
      const pending = f.connect();
      const socket = f.lastSocket();
      socket.open();
      socket.receive({ type, requestId: socket.sent[0].requestId, payload });
      await assert.rejects(pending, (error: unknown) =>
        error instanceof ProtocolRequestError && error.code === code && error.message === message);
      assert.equal(f.client.getStatus(), 'DISCONNECTED');
    });
  }
});

// Disposing quietly is for a session nobody is looking at: one that never
// signed in has nothing for the app to tear down, one that ever did has.
test('a client that never signed in can be disposed without announcing a departure', async context => {
  type Prepared = { settled?: Promise<void> };
  const cases: Array<[string, (f: ReturnType<typeof fixture>) => Promise<Prepared>, boolean]> = [
    ['failed first attempt', async f => {
      const failed = assert.rejects(f.connect());
      f.lastSocket().drop();
      await failed;
      return {};
    }, false],
    ['attempt still under way', async f => {
      const settled = assert.rejects(f.connect(), { name: 'AbortError' });
      f.lastSocket().open();
      return { settled };
    }, false],
    ['signed in, then dropped', async f => {
      await f.connected();
      f.lastSocket().drop();
      return {};
    }, true],
    ['signed in once, then a new attempt failed', async f => {
      await f.connected();
      const failed = assert.rejects(f.connect());
      f.lastSocket().drop();
      await failed;
      return {};
    }, true],
  ];
  for (const [label, prepare, announced] of cases) {
    await context.test(label, async nested => {
      const f = fixture(nested);
      const departures: NetworkDisconnectedPayload[] = [];
      let disposals = 0;
      const off = [
        appEvents.on('network.disconnected', payload => departures.push(payload)),
        appEvents.on('network.disposed', () => { disposals++; }),
      ];
      nested.after(() => off.forEach(unbind => unbind()));
      const { settled } = await prepare(f);
      f.client.dispose({ quiet: true });
      await settled;
      assert.deepEqual(departures, announced ? [{ cause: 'local' }] : []);
      assert.equal(disposals, 1, 'Its own listeners still learn the client is gone');
      assert.equal(f.client.hasConnectedOnce(), announced);
    });
  }
  await context.test('disposing as before still announces a failed attempt', async nested => {
    const f = fixture(nested);
    let departures = 0;
    nested.after(appEvents.on('network.disconnected', () => { departures++; }));
    const failed = assert.rejects(f.connect());
    f.lastSocket().drop();
    await failed;
    f.client.dispose();
    assert.equal(departures, 1);
  });
});

test('a background server update notice reaches global UI and keeps reconnecting with its identity', async context => {
  const f = fixture(context);
  f.client.sessionKey = 'background-server';
  await f.connected();
  f.lastSocket().receive({ type: MessageType.SERVER_SETTINGS_UPDATED, payload: { name: 'Remote fixture server' } });
  const notices: ServerShutdownNotice[] = [];
  const off = appEvents.on('network.server_shutdown', notice => notices.push(notice));
  setSessionEventRouter(() => {});
  context.after(() => {
    off();
    setForegroundContext(true);
    setSessionEventRouter((_key, _event, emit) => emit());
  });
  setForegroundContext(false);
  f.lastSocket().receive({ type: MessageType.SERVER_SHUTDOWN, payload: { reasonCode: 'update' } });
  assert.equal(notices.length, 0, 'UI waits for the borrowed background routing scope to finish');
  setForegroundContext(true);
  await setImmediate();
  assert.deepEqual(notices, [{ reasonCode: 'update', serverName: 'Remote fixture server', sessionKey: 'background-server' }],
    'The notice names its session, so the UI can tell a background server from the one in use');
  assert.equal(f.client.getStatus(), 'RECONNECTING');
  context.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(f.sockets.length, 2, 'An update restart reconnects on its own, like any dropped socket');
});

const SERVER_KEY = `302a300506032b6570032100${'1'.repeat(64)}`;
const OTHER_KEY = `302a300506032b6570032100${'2'.repeat(64)}`;
const bound = (serverKey: string) => ({ nonce: NONCE, serverKey, serverSignature: 'c'.repeat(128) });

function hostedFixture(context: TestContext, status: () => Promise<HostServerStatus>) {
  const f = fixture(context);
  const previousCreated = connectionStore.createdServers;
  const previousSaved = [...connectionStore.savedServers];
  connectionStore.createdServers = [{
    id: 'owned-key-fixture', name: 'Owned', port: 3000,
    voiceChannel: 'Geral', textChannel: 'geral', createdAt: 1, lastStarted: 1,
  }];
  connectionStore.addSavedServer({ host: '127.0.0.1', port: 3000, name: 'Owned', lastConnected: 1 });
  connectionStore.pinServerKey({ host: '127.0.0.1', port: 3000 }, SERVER_KEY);
  f.browser.api.hostServerStatus = status;
  context.after(() => {
    connectionStore.createdServers = previousCreated;
    connectionStore.removeSavedServer('127.0.0.1', 3000);
    connectionStore.savedServers = previousSaved;
  });
  return f;
}

test('a hosted server replaces a stale local pin only with the key supplied by its own main-process instance', async context => {
  const f = hostedFixture(context, async () => ({ servers: [
    { port: 3000, serverId: 'owned-key-fixture', serverKey: OTHER_KEY },
  ] }));
  const joined = await signIn(f, '127.0.0.1', bound(OTHER_KEY));
  assert.equal(joined.outcome, 'joined');
  assert.deepEqual(joined.signed, [{ binding: { serverKey: OTHER_KEY, serverSignature: 'c'.repeat(128) } }]);
  assert.equal(connectionStore.findSavedServer({ host: '127.0.0.1', port: 3000 })?.serverKey, OTHER_KEY);
  const oldKey = await signIn(f, '127.0.0.1', bound(SERVER_KEY));
  assert.deepEqual([oldKey.outcome, oldKey.signed.length], [t('network.serverKeyChanged'), 0]);
  const downgraded = await signIn(f, '127.0.0.1', { nonce: NONCE });
  assert.deepEqual([downgraded.outcome, downgraded.signed.length], [t('network.serverKeyMissing'), 0]);
});

test('a created entry alone, a stopped server or another instance on its port cannot replace a pin', async context => {
  for (const servers of [
    [],
    [{ port: 3000, serverId: 'another-instance', serverKey: OTHER_KEY }],
    [{ port: 3001, serverId: 'owned-key-fixture', serverKey: OTHER_KEY }],
    [{ port: 3000, serverId: 'owned-key-fixture' }],
  ]) {
    await context.test(JSON.stringify(servers), async nested => {
      const f = hostedFixture(nested, async () => ({ servers }));
      const result = await signIn(f, '127.0.0.1', bound(OTHER_KEY));
      assert.deepEqual([result.outcome, result.signed.length], [t('network.serverKeyChanged'), 0]);
      assert.equal(connectionStore.findSavedServer({ host: '127.0.0.1', port: 3000 })?.serverKey, SERVER_KEY);
    });
  }
});

test('a local runtime never vouches for a remote address, even when it has the same port', async context => {
  const f = hostedFixture(context, async () => { assert.fail('Remote addresses must not consult local hosting'); });
  connectionStore.addSavedServer({ host: 'owned-remote.test', port: 3000, name: 'Remote', lastConnected: 1 });
  connectionStore.pinServerKey({ host: 'owned-remote.test', port: 3000 }, SERVER_KEY);
  context.after(() => connectionStore.removeSavedServer('owned-remote.test', 3000));
  const result = await signIn(f, 'owned-remote.test', bound(OTHER_KEY));
  assert.deepEqual([result.outcome, result.signed.length], [t('network.serverKeyChanged'), 0]);
});

test('a local server must still prove its key, and failed authentication keeps the previous pin', async context => {
  const f = hostedFixture(context, async () => ({ servers: [
    { port: 3000, serverId: 'owned-key-fixture', serverKey: OTHER_KEY },
  ] }));
  f.browser.api.signChallenge = async () => ({ refused: 'server-signature' });
  const pending = assert.rejects(f.client.connect('127.0.0.1', 3000, identity, 'Fixture'),
    { message: t('network.serverKeyInvalid') });
  f.lastSocket().open();
  f.lastSocket().auth(MessageType.AUTH_CHALLENGE, bound(OTHER_KEY));
  await pending;
  assert.equal(f.lastSocket().sent.some(message => message.type === MessageType.AUTH_CHALLENGE_RESPONSE), false);
  assert.equal(connectionStore.findSavedServer({ host: '127.0.0.1', port: 3000 })?.serverKey, SERVER_KEY);
});

test('a cancelled connection cannot sign a challenge after local hosting status arrives late', async context => {
  let resolveStatus: (status: HostServerStatus) => void = () => assert.fail('Status not requested');
  const status = new Promise<HostServerStatus>(resolve => { resolveStatus = resolve; });
  const f = hostedFixture(context, () => status);
  let signatures = 0;
  f.browser.api.signChallenge = async () => { signatures++; return { signature: 'fixture-signature' }; };
  const pending = assert.rejects(f.client.connect('127.0.0.1', 3000, identity, 'Fixture'), { name: 'AbortError' });
  f.lastSocket().open();
  f.lastSocket().auth(MessageType.AUTH_CHALLENGE, bound(OTHER_KEY));
  f.client.disconnect();
  resolveStatus({ servers: [{ port: 3000, serverId: 'owned-key-fixture', serverKey: OTHER_KEY }] });
  await pending;
  await setImmediate();
  assert.equal(signatures, 0);
  assert.equal(connectionStore.findSavedServer({ host: '127.0.0.1', port: 3000 })?.serverKey, SERVER_KEY);
});

/** One sign-in at `host`: the server presents `challenge`, and admits whatever answer comes back. */
async function signIn(f: ReturnType<typeof fixture>, host: string, challenge: Record<string, unknown>) {
  const signed: { binding?: ServerChallengeBinding }[] = [];
  f.browser.api.signChallenge = async (_nonce, binding) => {
    signed.push({ binding });
    return { signature: 'fixture-signature' };
  };
  const pending = f.client.connect(host, 3000, identity, 'Fixture')
    .then(() => 'joined', (error: unknown) => error instanceof Error ? error.message : String(error));
  const socket = f.lastSocket();
  socket.open();
  socket.auth(MessageType.AUTH_CHALLENGE, challenge);
  await setImmediate();
  const answered = socket.sent.some(message => message.type === MessageType.AUTH_CHALLENGE_RESPONSE);
  if (answered) socket.auth();
  const outcome = await pending;
  f.client.disconnect();
  return { outcome, answered, signed };
}

test('the first protected sign-in pins the server key, and later ones are bound to it (#821)', async context => {
  const f = fixture(context);
  const first = await signIn(f, 'pin.test', bound(SERVER_KEY));
  assert.equal(first.outcome, 'joined');
  assert.deepEqual(first.signed, [{ binding: { serverKey: SERVER_KEY, serverSignature: 'c'.repeat(128) } }]);
  assert.equal(connectionStore.serverKeyExpectation({ host: 'pin.test', port: 3000 }).pinned, SERVER_KEY);
  // Saving the server afterwards (as the invitation and add-server flows do) keeps the pin.
  connectionStore.addSavedServer({ host: 'pin.test', port: 3000, name: 'Pinned', lastConnected: 1 });
  assert.equal(connectionStore.findSavedServer({ host: 'pin.test', port: 3000 })?.serverKey, SERVER_KEY);
  assert.equal((await signIn(f, 'pin.test', bound(SERVER_KEY))).outcome, 'joined');

  // No other key, and no downgrade to the bare nonce, at that address: nothing is signed.
  for (const [challenge, message] of [
    [bound(OTHER_KEY), t('network.serverKeyChanged')],
    [{ nonce: NONCE }, t('network.serverKeyMissing')],
  ] as const) {
    const refused = await signIn(f, 'pin.test', challenge);
    assert.deepEqual([refused.outcome, refused.answered, refused.signed.length], [message, false, 0]);
  }
  // A server that never presented a key keeps the bare nonce.
  const legacy = await signIn(f, 'legacy.test', { nonce: NONCE });
  assert.deepEqual([legacy.outcome, legacy.signed], ['joined', [{ binding: undefined }]]);
  assert.equal(connectionStore.serverKeyExpectation({ host: 'legacy.test', port: 3000 }).pinned, undefined);
});

test('a new address presenting a pinned key is refused, even through an invitation, unless added to that server (#821)', async context => {
  const f = fixture(context);
  connectionStore.addSavedServer({ host: 'home.test', port: 3000, name: 'Home', lastConnected: 1 });
  connectionStore.pinServerKey({ host: 'home.test', port: 3000 }, SERVER_KEY);

  const relay = await signIn(f, 'relay.test', bound(SERVER_KEY));
  assert.deepEqual([relay.outcome, relay.answered], [t('network.serverKeyOfOtherServer'), false]);
  const forget = connectionStore.expectInvitedServerKey({ host: 'relay.test', port: 3000 }, SERVER_KEY);
  const invited = await signIn(f, 'relay.test', bound(SERVER_KEY));
  forget();
  assert.deepEqual([invited.outcome, invited.answered], [t('network.serverKeyOfOtherServer'), false]);

  const home = connectionStore.findSavedServer({ host: 'home.test', port: 3000 });
  assert.ok(home);
  assert.ok(connectionStore.addServerAddress(home, { host: 'lan.test', port: 3000 }));
  assert.equal(connectionStore.addServerAddress(home, { host: 'lan.test', port: 3000 }), null, 'An address is saved once');
  assert.equal((await signIn(f, 'lan.test', bound(SERVER_KEY))).outcome, 'joined');
  assert.equal(connectionStore.findSavedServer({ host: 'lan.test', port: 3000 })?.serverKey, SERVER_KEY);
});

test('only an invitation naming the new key replaces a pinned one, and the server must prove it (#821)', async context => {
  const f = fixture(context);
  connectionStore.addSavedServer({ host: 'moved.test', port: 3000, name: 'Moved', lastConnected: 1 });
  connectionStore.pinServerKey({ host: 'moved.test', port: 3000 }, SERVER_KEY);
  const address = { host: 'moved.test', port: 3000 };

  const forget = connectionStore.expectInvitedServerKey(address, OTHER_KEY);
  // The invitation names OTHER_KEY: the old key is now the one refused.
  assert.equal((await signIn(f, 'moved.test', bound(SERVER_KEY))).outcome, t('network.serverKeyChanged'));
  f.browser.api.signChallenge = async () => ({ refused: 'server-signature' });
  const pending = assert.rejects(f.client.connect('moved.test', 3000, identity, 'Fixture'), { message: t('network.serverKeyInvalid') });
  f.lastSocket().open();
  f.lastSocket().auth(MessageType.AUTH_CHALLENGE, bound(OTHER_KEY));
  await pending;
  f.client.disconnect();
  assert.equal(connectionStore.findSavedServer(address)?.serverKey, SERVER_KEY, 'A refused sign-in pins nothing');

  assert.equal((await signIn(f, 'moved.test', bound(OTHER_KEY))).outcome, 'joined');
  forget();
  assert.equal(connectionStore.findSavedServer(address)?.serverKey, OTHER_KEY);
  assert.deepEqual(connectionStore.serverKeyExpectation(address), { pinned: OTHER_KEY, invited: undefined });
});

test('the web version dials a server saved without its transport over TLS, as a profile from the desktop has it', async context => {
  const f = fixture(context);
  Object.assign(f.browser.api, { capabilities: { plainRemoteServers: false } });
  const attempt = f.client.connect('192.168.0.10', 3000, identity, 'Fixture');
  assert.equal(f.lastSocket().url, 'wss://192.168.0.10:3000');
  f.lastSocket().drop();
  await assert.rejects(attempt, error => error instanceof SecureServerRequiredError
    && error.message === t('network.webSecureFailed', { host: '192.168.0.10', port: 3000 }));
  assert.equal(f.client.getStatus(), 'DISCONNECTED');
});

test('the web version still dials this machine and secure servers, and words a failed secure one (#858)', async context => {
  const f = fixture(context);
  Object.assign(f.browser.api, { capabilities: { plainRemoteServers: false } });
  const secure = { host: 'chat.example', port: 443 };
  setServerTransport(secure, true);
  context.after(() => setServerTransport(secure, false));

  const local = f.client.connect('localhost', 48731, identity, 'Fixture');
  assert.equal(f.lastSocket().url, 'ws://localhost:48731');
  f.lastSocket().drop();
  await assert.rejects(local, error => !(error instanceof SecureServerRequiredError)
    && error instanceof Error && error.message === t('network.genericConnectError'));

  const remote = f.client.connect(secure.host, secure.port, identity, 'Fixture');
  assert.equal(f.lastSocket().url, 'wss://chat.example:443');
  f.lastSocket().drop();
  await assert.rejects(remote, error => error instanceof SecureServerRequiredError
    && error.message === t('network.webSecureFailed', { host: 'chat.example', port: 443 }));
});

const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.3 Safari/605.1.15';
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

function useUserAgent(context: TestContext, userAgent: string): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent } });
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
}

test('WebKit releases a socket to an IP address with a companion closed before it connects (#883)', async context => {
  useUserAgent(context, SAFARI_UA);
  const f = fixture(context);
  const pending = f.client.connect('147.15.118.243', 3000, identity, 'Fixture');
  assert.equal(f.sockets.length, 2);
  const [socket, companion] = f.sockets;
  assert.equal(companion.url, socket.url);
  assert.equal(companion.readyState, f.Socket.CLOSED);
  assert.equal(companion.sent.length, 0);
  socket.open();
  socket.auth();
  await pending;
  assert.equal(f.client.getStatus(), 'CONNECTED');
});

for (const [label, userAgent, host] of [
  ['Chromium', CHROME_UA, '147.15.118.243'],
  ['WebKit with a DNS name', SAFARI_UA, 'chat.example'],
  ['WebKit with loopback', SAFARI_UA, '127.0.0.1'],
] as const) {
  test(`${label} opens a single socket (#883)`, async context => {
    useUserAgent(context, userAgent);
    const f = fixture(context);
    const pending = f.client.connect(host, 3000, identity, 'Fixture');
    assert.equal(f.sockets.length, 1);
    f.lastSocket().open();
    f.lastSocket().auth();
    await pending;
    assert.equal(f.client.getStatus(), 'CONNECTED');
  });
}
