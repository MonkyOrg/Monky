import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { MessageType, type ServerChallengeBinding } from '@monky/shared';
import {
  EventBus, ProtocolClient, ServerTransports, coreText, isAbortError, silentLogger,
  type ProtocolClientEvents, type ProtocolClientHost, type ServerAddress,
} from '../src';

interface Sent { type: string; requestId?: string; payload: Record<string, unknown> }

function fixture(context: TestContext, overrides: Partial<ProtocolClientHost> = {}) {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 100_000 });
  context.mock.method(Math, 'random', () => 0.5);
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    sent: Sent[] = [];
    answersPings = true;
    constructor(readonly url: string) { sockets.push(this); }
    send(data: string) {
      const message: Sent = JSON.parse(data);
      this.sent.push(message);
      if (message.type === MessageType.PING && this.answersPings) this.receive({ type: MessageType.PONG, payload: {} });
    }
    open() { this.readyState = 1; this.onopen?.(); }
    close() { this.readyState = 3; }
    drop() { this.readyState = 3; this.onclose?.(); }
    receive(message: { type: string; requestId?: string; payload: unknown }) { this.onmessage?.({ data: JSON.stringify(message) }); }
    authRequest() {
      const request = this.sent.find(message => message.type === MessageType.AUTH_CONNECT);
      assert.ok(request?.requestId);
      return request;
    }
  }
  // The runtime's own constructor, as every app's host uses it; here it builds the fake.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: FakeSocket });
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'WebSocket', original);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
  });
  const pinned: Array<[ServerAddress, string]> = [];
  const signed: Array<ServerChallengeBinding | undefined> = [];
  const routed: string[] = [];
  const resumed: Array<() => void> = [];
  const bus = new EventBus<ProtocolClientEvents>();
  const host: ProtocolClientHost = {
    log: silentLogger,
    transports: new ServerTransports(() => true),
    serverKeys: {
      expectation: () => ({}),
      pinnedElsewhere: () => false,
      pin: (address, key) => { pinned.push([address, key]); },
      ownerClaimFor: () => undefined,
    },
    events: { bus, route: (_key, event, emit) => { routed.push(event); emit(); }, outsideRouting: emit => emit() },
    deviceId: () => 'phone-1',
    protocolOffer: () => ({ minimumVersion: 1, features: ['chat-delivery'] }),
    presence: () => ({ brb: true }),
    isGuestKey: () => false,
    localServerKey: () => undefined,
    signChallenge: async (_nonce, binding) => { signed.push(binding); return { signature: 'signed' }; },
    diagnoseFailure: async () => new Error('unreachable'),
    createSocket: url => new WebSocket(url),
    needsSocketNudge: () => false,
    onOnline: () => () => {},
    onResume: listener => { resumed.push(listener); return () => {}; },
    ...overrides,
  };
  const client = new ProtocolClient(host);
  context.after(() => client.dispose());
  const last = () => {
    const socket = sockets.at(-1);
    assert.ok(socket);
    return socket;
  };
  return { client, host, sockets, last, pinned, signed, routed, bus, resume: () => resumed.forEach(listener => listener()) };
}

const identity = { clientId: 'client', publicKey: 'public-key' };

test('signing in carries what the platform says: device, offer and presence', async context => {
  const f = fixture(context);
  const pending = f.client.connect('Example.org', 3000, identity, 'Phone');
  assert.equal(f.last().url, 'ws://Example.org:3000');
  f.last().open();
  const request = f.last().authRequest();
  assert.equal(request.payload.deviceId, 'phone-1');
  assert.equal(request.payload.brb, true);
  assert.deepEqual(request.payload.protocolOffer, { minimumVersion: 1, features: ['chat-delivery'] });
  f.last().receive({ type: MessageType.AUTH_SUCCESS, requestId: request.requestId, payload: {} });
  await pending;
  assert.equal(f.client.getStatus(), 'CONNECTED');
  assert.ok(f.routed.includes('network.connected'));
});

test('a server proving its key gets a bound signature, and the key is pinned once it lets the member in', async context => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { serverAuthChallenge } = await import('@monky/shared');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const serverKey = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const nonce = 'ab'.repeat(32);
  const serverSignature = sign(null, Buffer.from(serverAuthChallenge(nonce, serverKey)), privateKey).toString('hex');

  const f = fixture(context);
  const pending = f.client.connect('example.org', 3000, identity, 'Phone');
  f.last().open();
  const request = f.last().authRequest();
  f.last().receive({ type: MessageType.AUTH_CHALLENGE, requestId: request.requestId, payload: { nonce, serverKey, serverSignature } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.signed, [{ serverKey, serverSignature }]);
  const response = f.last().sent.find(message => message.type === MessageType.AUTH_CHALLENGE_RESPONSE);
  assert.equal(response?.payload.signature, 'signed');
  assert.deepEqual(f.pinned, [], 'nothing is pinned before the server accepts the sign-in');
  f.last().receive({ type: MessageType.AUTH_SUCCESS, requestId: request.requestId, payload: {} });
  await pending;
  assert.deepEqual(f.pinned, [[{ host: 'example.org', port: 3000 }, serverKey]]);
});

test('a key pinned at this address that the server no longer presents is refused before signing', async context => {
  const f = fixture(context);
  f.host.serverKeys.expectation = () => ({ pinned: 'aa'.repeat(44) });
  const pending = assert.rejects(f.client.connect('example.org', 3000, identity, 'Phone'),
    (error: Error) => error.message === coreText('network.serverKeyMissing'));
  f.last().open();
  const request = f.last().authRequest();
  f.last().receive({ type: MessageType.AUTH_CHALLENGE, requestId: request.requestId, payload: { nonce: 'cd'.repeat(32) } });
  await pending;
  assert.deepEqual(f.signed, []);
});

test('a dropped connection redials the address the person typed, without asking again', async context => {
  const f = fixture(context);
  const pending = f.client.connect('[::1]', 3000, identity, 'Phone');
  f.last().open();
  f.last().receive({ type: MessageType.AUTH_SUCCESS, requestId: f.last().authRequest().requestId, payload: {} });
  await pending;
  f.last().drop();
  assert.equal(f.client.getStatus(), 'RECONNECTING');
  context.mock.timers.tick(60_000);
  assert.equal(f.sockets.length, 2);
  assert.equal(f.last().url, 'ws://[::1]:3000');
});

test('a cancelled request rejects as an AbortError on every runtime', async context => {
  const f = fixture(context);
  const pending = f.client.connect('example.org', 3000, identity, 'Phone');
  f.last().open();
  f.last().receive({ type: MessageType.AUTH_SUCCESS, requestId: f.last().authRequest().requestId, payload: {} });
  await pending;
  const request = f.client.sendRequest(MessageType.CHAT_LOAD_HISTORY, { channelId: 'general' }, 'history-1');
  assert.equal(f.client.cancelRequest('history-1'), true);
  await assert.rejects(request, (error: unknown) => isAbortError(error));
});

test('back from a pause, as a phone from the background, the heartbeat pings again instead of dropping the socket', async context => {
  const f = fixture(context);
  const pending = f.client.connect('example.org', 3000, identity, 'Phone');
  f.last().open();
  f.last().receive({ type: MessageType.AUTH_SUCCESS, requestId: f.last().authRequest().requestId, payload: {} });
  await pending;
  // A minute passed with no timer running, as React Native does with a paused activity: the
  // last answer is that old when the app comes back and the overdue tick finally runs.
  f.client['lastPongAt'] -= 60_000;
  const pings = f.last().sent.filter(message => message.type === MessageType.PING).length;
  f.resume();
  assert.equal(f.last().sent.filter(message => message.type === MessageType.PING).length, pings + 1);
  context.mock.timers.tick(5_000);
  assert.equal(f.client.getStatus(), 'CONNECTED');
  // A socket that then stays silent is still retired.
  f.last().answersPings = false;
  context.mock.timers.tick(15_000);
  assert.equal(f.client.getStatus(), 'RECONNECTING');
});
