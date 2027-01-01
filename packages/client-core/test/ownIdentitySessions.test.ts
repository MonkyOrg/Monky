import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageType, type OwnIdentitySession } from '@monky/shared';
import { OwnIdentitySessions, type IdentityServer } from '../src';

const session = (sessionId: string, deviceId: string, current = false): OwnIdentitySession => ({ sessionId, deviceId, current, connectedAt: 1 });

interface FakeServer extends IdentityServer {
  asked: Array<{ type: MessageType; payload: object }>;
}

function server(answer: (type: MessageType) => unknown, features: string[] = ['identity-sessions'], publicKey = 'me'): FakeServer {
  const asked: FakeServer['asked'] = [];
  return {
    asked,
    client: {
      getStatus: () => 'CONNECTED', getConnectionId: () => 'connection', cancelRequest: () => true,
      sendRequest: async (type: MessageType, payload: object) => { asked.push({ type, payload }); return answer(type); },
    },
    serverStore: {
      serverDetails: { id: 'srv', protocol: { version: 1, minimumVersion: 1, features } },
      currentUser: { id: 'u', sessionId: 's', isBot: false, publicKey },
    },
  };
}

test('devices are joined across the servers of the identity, and the silent ones are counted', async () => {
  const servers = [
    server(() => ({ sessions: [session('a', 'phone', true), session('b', 'pc')] })),
    server(() => ({ sessions: [session('c', 'phone')] })),
    server(() => ({ sessions: [] }), []),
    server(() => { throw new Error('refused'); }),
    server(() => ({ sessions: [session('x', 'stranger')] }), ['identity-sessions'], 'someone else'),
  ];
  const failures: string[] = [];
  const own = new OwnIdentitySessions({ publicKey: 'me', servers: () => servers, failed: action => failures.push(action) });
  const list = await own.read();
  assert.deepEqual(list?.devices.map(device => [device.id, device.current, device.connections.length]), [['phone', true, 2], ['pc', false, 1]]);
  assert.deepEqual([list?.consulted, list?.unavailable], [2, 2]);
  assert.deepEqual(failures, ['read']);
});

test('a read overtaken by another answers nothing', async () => {
  const waiting: Array<(value: unknown) => void> = [];
  const servers = [server(() => new Promise(resolve => waiting.push(resolve)))];
  const own = new OwnIdentitySessions({ publicKey: 'me', servers: () => servers, failed: () => assert.fail('nothing failed') });
  const first = own.read();
  const second = own.read();
  for (const answer of waiting) answer({ sessions: [session('a', 'phone')] });
  assert.equal(await first, null);
  assert.equal((await second)?.devices.length, 1);
});

test('signing a device out reaches every server still there, even when a read starts meanwhile', async () => {
  let release: (value: unknown) => void = () => undefined;
  const slow = server(type => type === MessageType.IDENTITY_SESSION_DISCONNECT
    ? new Promise(resolve => { release = resolve; }) : { sessions: [session('a', 'pc')] });
  const gone = server(() => ({ sessions: [session('b', 'pc')] }));
  const last = server(() => ({ sessions: [session('c', 'pc')] }));
  let servers = [slow, gone, last];
  const own = new OwnIdentitySessions({ publicKey: 'me', servers: () => servers, failed: () => assert.fail('nothing failed') });
  const device = (await own.read())?.devices[0];
  assert.ok(device);
  const leaving = own.disconnect(device);
  servers = [slow, last];
  await own.read();
  release({});
  await leaving;
  const signedOut = (target: FakeServer) => target.asked.filter(({ type }) => type === MessageType.IDENTITY_SESSION_DISCONNECT).map(({ payload }) => payload);
  assert.deepEqual([slow, gone, last].map(signedOut), [[{ sessionId: 'a' }], [], [{ sessionId: 'c' }]]);
});
