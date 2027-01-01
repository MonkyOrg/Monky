import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { MessageType, PROTOCOL_VERSION, ProtocolErrorCode, createProtocolOffer, type ProtocolMessage, type ServerSettingsUpdatedPayload } from '@monky/shared';
import { WebSocketServer } from './infrastructure/websocket/WebSocketServer';
import type { ClientSession } from './infrastructure/websocket/ClientSession';
import { AuthService, serverSettingsPayload } from './application/services/AuthService';
import { BotLocalExecutionService } from './application/services/BotLocalExecutionService';
import { SignalingService } from './application/services/SignalingService';
import { CoturnManager } from './infrastructure/turn/CoturnManager';
import { Logger } from './infrastructure/logger/Logger';
import { SfuManager } from './infrastructure/sfu/SfuManager';
import type { ServerRecord } from './domain/entities';
import { SERVER_SETTING_DEFAULTS } from './domain/serverSettings';
import { createFixture, identity, record as asRecord } from './testFixtures/bots';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const flush = async () => { for (let index = 0; index < 16; index++) await Promise.resolve(); };

function fixture() {
  const server = Object.create(WebSocketServer.prototype) as WebSocketServer;
  const ws = Object.create(WebSocket.prototype) as WebSocket;
  Object.defineProperty(ws, 'readyState', { value: WebSocket.OPEN });
  const session: ClientSession = {
    ws, sessionId: 'admin-session', lastSeenAt: 0, ip: '127.0.0.1', messageQueue: Promise.resolve(),
    protocol: { version: 36, minimumVersion: 35, features: ['dm-relay'] },
    user: { id: 'admin', clientId: 'admin-key', sessionId: 'admin-session', nickname: 'Admin', status: 'ONLINE', joinedAt: 1 },
  };
  const record: ServerRecord = {
    ...SERVER_SETTING_DEFAULTS, id: 'server', name: 'Server', createdAt: 1, maxUsers: 0, passwordHash: '',
    voiceMode: 'p2p', turnEnabled: false, turnSecret: 'test-secret', dmRelayEnabled: true,
  };
  let allowed = true;
  let running = false;
  let writes = 0;
  let localModeChanges = 0;
  const messages: ProtocolMessage[] = [];
  server['sessions'] = new Map([[ws, session]]);
  server['sessionSockets'] = new Map([['admin-session', ws]]);
  server['botLocalExecution'] = Object.create(BotLocalExecutionService.prototype) as typeof server['botLocalExecution'];
  server['botLocalExecution'].voiceModeChanged = () => { localModeChanges++; };
  server['serverRepo'] = {
    getServer: async () => ({ ...record }), createServer: async () => {},
    updateServer: async (patch) => { Object.assign(record, patch); },
  };
  const auth = Object.create(AuthService.prototype) as AuthService;
  auth.updateServerSettings = async (patch) => {
    writes++;
    if (patch.name !== undefined) record.name = patch.name;
    if (patch.voiceMode !== undefined) record.voiceMode = patch.voiceMode;
    if (patch.turnEnabled !== undefined) record.turnEnabled = patch.turnEnabled;
    if (patch.dmRelayEnabled !== undefined) record.dmRelayEnabled = patch.dmRelayEnabled;
    if (record.voiceMode === 'sfu') record.turnEnabled = false;
    return { success: true, settings: serverSettingsPayload(record, { usedBytes: 0, maxTotalBytes: 1, maxFileBytes: 1 }) };
  };
  server['authService'] = auth;
  server['channelService'] = { getAfkChannelId: async () => null } as unknown as WebSocketServer['channelService'];
  const turn = Object.create(CoturnManager.prototype) as CoturnManager;
  turn.start = async () => { running = true; return true; };
  turn.stop = async () => { running = false; };
  turn.isRunning = () => running;
  server['coturnManager'] = turn;
  server['serverSettings']['ensureRelayCanRun'] = async () => null;
  server['signalingService'] = Object.create(SignalingService.prototype) as SignalingService;
  const sfu = new SfuManager();
  sfu.checkPortAvailability = async () => ({ port: 40000 });
  sfu.init = async () => true;
  server['sfuManager'] = sfu;
  server['authorizer'].requirePermission = async (_session, _permission, requestId) => {
    if (!allowed) server['sendError'](ws, ProtocolErrorCode.PERMISSION_DENIED, 'Permission revoked', requestId);
    return allowed;
  };
  server['broadcast'] = (message) => { messages.push(message); };
  server['send'] = (_socket, message) => { messages.push(message); };
  return {
    server, session, record, messages, turn, sfu, writes: () => writes, localModeChanges: () => localModeChanges,
    revoke: () => { allowed = false; },
  };
}

test('settings acknowledgement waits for TURN installation and actual activation, not progress or persistence', async () => {
  const f = fixture();
  const installation = deferred();
  const activation = deferred();
  f.server['serverSettings']['ensureRelayCanRun'] = async () => { await installation.promise; return null; };
  f.server['serverSettings']['applyTurnState'] = async () => { await activation.promise; };
  const pending = f.server['serverSettings'].update(f.session, { turnEnabled: true }, 'turn-request');
  await flush();
  assert.equal(f.writes(), 0);
  assert.equal(f.messages.length, 0);
  installation.resolve();
  await flush();
  assert.equal(f.record.turnEnabled, true);
  assert.equal(f.messages.length, 0, 'persistence is not runtime completion');
  activation.resolve();
  await pending;
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_SETTINGS_UPDATED);
  assert.equal(f.messages.at(-1)?.requestId, 'turn-request');
});

test('failed TURN startup publishes persisted false before a correlated error, and allows a real retry', async (t) => {
  const f = fixture();
  f.turn.start = async () => false;
  t.mock.method(CoturnManager, 'checkPortReachability', async () => null);
  await f.server['serverSettings'].update(f.session, { turnEnabled: true }, 'failed-start');
  assert.equal(f.record.turnEnabled, false);
  assert.equal(f.messages[0]?.type, MessageType.SERVER_SETTINGS_UPDATED);
  assert.equal(f.messages[0]?.requestId, undefined);
  assert.equal((f.messages[0]?.payload as ServerSettingsUpdatedPayload).turnEnabled, false);
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_ERROR);
  assert.equal(f.messages.at(-1)?.requestId, 'failed-start');
  f.turn.start = async () => true;
  f.turn.isRunning = () => true;
  await f.server['serverSettings'].update(f.session, { turnEnabled: true }, 'retry-start');
  assert.equal(f.record.turnEnabled, true);
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_SETTINGS_UPDATED);
  assert.equal(f.messages.at(-1)?.requestId, 'retry-start');
});

test('a spawned relay that died before acknowledgement cannot report success', async () => {
  const f = fixture();
  f.turn.start = async () => true;
  f.turn.isRunning = () => false;
  await f.server['serverSettings'].update(f.session, { turnEnabled: true }, 'dead-process');
  assert.equal(f.record.turnEnabled, false);
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_ERROR);
  assert.equal(f.messages.at(-1)?.requestId, 'dead-process');
});

test('DM relay setting persists, broadcasts, and requires negotiated support', async () => {
  const f = fixture();
  await f.server['serverSettings'].update(f.session, { dmRelayEnabled: false }, 'dm-off');
  assert.equal(f.record.dmRelayEnabled, false);
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_SETTINGS_UPDATED);
  assert.equal(f.messages.at(-1)?.requestId, 'dm-off');
  assert.equal((f.messages.at(-1)?.payload as ServerSettingsUpdatedPayload).dmRelayEnabled, false);
  const legacy = fixture();
  legacy.session.protocol = { version: 35, minimumVersion: 35, features: [] };
  await legacy.server['serverSettings'].update(legacy.session, { dmRelayEnabled: false }, 'legacy-dm');
  assert.equal(legacy.record.dmRelayEnabled, true);
  assert.equal(legacy.messages.at(-1)?.type, MessageType.SERVER_ERROR);
  assert.equal(legacy.messages.at(-1)?.requestId, 'legacy-dm');
  assert.equal((legacy.messages.at(-1)?.payload as { code: ProtocolErrorCode }).code, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
});

test('AFK settings require negotiated support and reach no write when refused', async () => {
  const legacy = fixture();
  legacy.session.protocol = { version: 38, minimumVersion: 35, features: ['dm-relay'] };
  for (const patch of [{ afkChannelEnabled: true }, { afkChannelName: 'AFK' }, { afkTimeoutSeconds: 300 }]) {
    await legacy.server['serverSettings'].update(legacy.session, patch, 'legacy-afk');
    assert.equal(legacy.messages.at(-1)?.type, MessageType.SERVER_ERROR);
    assert.equal((legacy.messages.at(-1)?.payload as { code: ProtocolErrorCode }).code, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  }
  const current = fixture();
  current.session.protocol = { version: 38, minimumVersion: 35, features: ['afk-channel'] };
  await current.server['serverSettings'].update(current.session, { afkTimeoutSeconds: 45 }, 'invalid-afk');
  assert.equal((current.messages.at(-1)?.payload as { code: ProtocolErrorCode }).code, ProtocolErrorCode.BAD_REQUEST);
  assert.equal(legacy.writes() + current.writes(), 0);
});

test('SFU initialization failures reject the request before mode persistence and remain retryable', async () => {
  const f = fixture();
  f.sfu.init = async () => false;
  f.sfu.getLastError = () => 'Worker unavailable';
  await f.server['serverSettings'].update(f.session, { voiceMode: 'sfu' }, 'sfu-failed');
  assert.equal(f.record.voiceMode, 'p2p');
  assert.equal(f.writes(), 0);
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_ERROR);
  assert.equal(f.messages.at(-1)?.requestId, 'sfu-failed');
  assert.equal(f.localModeChanges(), 0);
  f.sfu.init = async () => true;
  await f.server['serverSettings'].update(f.session, { voiceMode: 'sfu' }, 'sfu-retry');
  assert.equal(f.record.voiceMode, 'sfu');
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_SETTINGS_UPDATED);
  assert.equal(f.messages.at(-1)?.requestId, 'sfu-retry');
  assert.equal(f.localModeChanges(), 1);
});

test('permission loss and replaced sessions during installation cannot commit a stale queued edit', async () => {
  for (const invalidation of ['permission', 'session']) {
    const f = fixture();
    const installation = deferred();
    f.server['serverSettings']['ensureRelayCanRun'] = async () => { await installation.promise; return null; };
    const pending = f.server['serverSettings'].update(f.session, { turnEnabled: true }, 'stale');
    await flush();
    if (invalidation === 'permission') f.revoke();
    else f.session.replaced = true;
    installation.resolve();
    await pending;
    assert.equal(f.writes(), 0);
    assert.equal(f.record.turnEnabled, false);
    assert.equal(f.messages.some((message) => message.type === MessageType.SERVER_SETTINGS_UPDATED), false);
  }
});

test('TURN in already-persisted SFU mode is refused before attempting an installation', async () => {
  const f = fixture();
  f.record.voiceMode = 'sfu';
  let installs = 0;
  f.server['serverSettings']['ensureRelayCanRun'] = async () => { installs++; return null; };
  await f.server['serverSettings'].update(f.session, { turnEnabled: true }, 'incompatible');
  assert.equal(installs, 0);
  assert.equal(f.writes(), 0);
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_ERROR);
  assert.equal(f.messages.at(-1)?.requestId, 'incompatible');
});

test('application heartbeat bypasses a long activation without reordering queued configuration changes', async () => {
  const f = fixture();
  const activation = deferred();
  f.server['serverSettings']['applyTurnState'] = async () => { await activation.promise; };
  const receive = (type: MessageType, payload: object, requestId: string) =>
    f.server['receiveMessage'](f.session, Buffer.from(JSON.stringify({ type, payload, requestId })));
  receive(MessageType.SERVER_UPDATE_SETTINGS, { turnEnabled: true }, 'activation');
  await flush();
  receive(MessageType.SERVER_UPDATE_SETTINGS, { name: 'After activation' }, 'rename');
  receive(MessageType.PING, { timestamp: 1 }, 'heartbeat');
  await flush();
  assert.equal(f.record.name, 'Server');
  assert.deepEqual(f.messages.map((message) => [message.type, message.requestId]), [[MessageType.PONG, 'heartbeat']]);
  activation.resolve();
  await f.session.messageQueue;
  assert.equal(f.record.name, 'After activation');
  assert.deepEqual(f.messages.filter((message) => message.type === MessageType.SERVER_SETTINGS_UPDATED).map((message) => message.requestId), ['activation', 'rename']);
});

test('unexpected asynchronous handler failure sends a correlated error and does not poison the socket queue', async () => {
  const f = fixture();
  const update = f.server['authService'].updateServerSettings;
  f.server['authService'].updateServerSettings = async () => { throw new Error('Persistence failed'); };
  f.server['receiveMessage'](f.session, Buffer.from(JSON.stringify({
    type: MessageType.SERVER_UPDATE_SETTINGS, payload: { name: 'Rejected name' }, requestId: 'failed-write',
  })));
  await f.session.messageQueue;
  assert.equal(f.record.name, 'Server');
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_ERROR);
  assert.equal(f.messages.at(-1)?.requestId, 'failed-write');
  f.server['authService'].updateServerSettings = update;
  f.server['receiveMessage'](f.session, Buffer.from(JSON.stringify({
    type: MessageType.SERVER_UPDATE_SETTINGS, payload: { name: 'Retry' }, requestId: 'retried-write',
  })));
  await f.session.messageQueue;
  assert.equal(f.record.name, 'Retry');
  assert.equal(f.messages.at(-1)?.type, MessageType.SERVER_SETTINGS_UPDATED);
  assert.equal(f.messages.at(-1)?.requestId, 'retried-write');
});

test('the TURN relay refuses TCP relays and every internal network, and writes only real addresses', () => {
  const manager = new CoturnManager('unused-data-dir');
  const lines = manager['buildConfig']('secret', '198.51.100.20', '10.0.0.5').split('\n');
  for (const expected of [
    'no-tcp-relay', 'no-multicast-peers', 'external-ip=198.51.100.20/10.0.0.5',
    'denied-peer-ip=127.0.0.0-127.255.255.255', 'denied-peer-ip=10.0.0.0-10.255.255.255',
    // Tailscale's carrier-grade NAT range, and IPv4 written as IPv6 (CVE-2026-27624).
    'denied-peer-ip=100.64.0.0-100.127.255.255', 'denied-peer-ip=::ffff:0.0.0.0-::ffff:255.255.255.255',
    'denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'denied-peer-ip=2002::-2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  ]) assert.ok(lines.includes(expected), expected);
  // Behind NAT the host's private address is reopened, and only that one (#827).
  assert.deepEqual(lines.filter((line) => line.startsWith('allowed-peer-ip')), ['allowed-peer-ip=10.0.0.5']);
  assert.ok(lines.indexOf('allowed-peer-ip=10.0.0.5') > lines.indexOf('denied-peer-ip=10.0.0.0-10.255.255.255'));

  // A host holding its public address on the interface stays as it was: no mapping, nothing reopened.
  for (const [external, local] of [['198.51.100.20', '198.51.100.20'], ['198.51.100.20', null], [null, '10.0.0.5']] as const) {
    const config = manager['buildConfig']('secret', external, local).split('\n');
    assert.equal(config.some((line) => line.startsWith('allowed-peer-ip')), false, `${external}/${local}`);
    assert.equal(config.some((line) => line.includes('/')), false, `${external}/${local}`);
  }

  // An address from an external service that carries a line break never becomes a directive.
  const injected = manager['buildConfig']('secret', '198.51.100.20\nallowed-peer-ip=10.0.0.1', '10.0.0.5\nno-auth');
  assert.equal(injected.includes('allowed-peer-ip'), false);
  assert.equal(injected.includes('no-auth'), false);
  assert.equal(injected.split('\n').some((line) => line.startsWith('external-ip')), false);
  // A mapping only pairs addresses of the same family.
  const mixed = manager['buildConfig']('secret', '2001:db8::1', '10.0.0.5').split('\n');
  assert.ok(mixed.includes('external-ip=2001:db8::1'));
  assert.equal(mixed.some((line) => line.startsWith('allowed-peer-ip')), false);
});

test('the TURN relay maps the interface the default route uses, not a Docker bridge or a VPN listed first (#827)', async (t) => {
  t.mock.method(os, 'networkInterfaces', () => ({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    tailscale0: [{ address: '100.101.102.103', family: 'IPv4', internal: false }],
    ens3: [{ address: 'fe80::1', family: 'IPv6', internal: false }, { address: '10.0.0.5', family: 'IPv4', internal: false }],
  }));
  let route: string | null = '10.0.0.7';
  t.mock.method(dgram.Socket.prototype, 'connect', function (this: dgram.Socket, _port: number, _address: string, connected: () => void) {
    if (route) queueMicrotask(connected);
    else queueMicrotask(() => this.emit('error', new Error('ENETUNREACH')));
  });
  t.mock.method(dgram.Socket.prototype, 'address', () => ({ address: route, family: 'IPv4', port: 40000 }));

  assert.equal(await CoturnManager['detectLocalIp'](), '10.0.0.7');
  // Without a route to the internet, the physical interface wins over bridges and tunnels.
  route = null;
  assert.equal(await CoturnManager['detectLocalIp'](), '10.0.0.5');
  // A host with only virtual interfaces still gets an address rather than none.
  assert.equal(CoturnManager['pickInterfaceAddress']({ docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false, netmask: '255.255.0.0', mac: '', cidr: null }] }), '172.17.0.1');
});

test('relay availability is probed off the event loop once for every sign-in, and again after an installation or a start (S-VOICE-6)', async (t) => {
  CoturnManager.invalidateAvailability();
  t.after(() => CoturnManager.invalidateAvailability());
  t.mock.method(Logger, 'warn', () => {});
  t.mock.method(os, 'platform', () => 'linux');
  // A host without coturn and without sudo, as far as any synchronous probe can tell.
  const blocking = t.mock.method(childProcess, 'spawnSync', () => ({ status: 1, stdout: '' }));
  let installed = false;
  const probes: string[] = [];
  t.mock.method(childProcess, 'execFile',
    (command: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) => {
      probes.push([command, ...args].join(' '));
      if (command === 'which') done(installed ? null : new Error('not found'), installed ? '/usr/bin/turnserver\n' : '');
      else done(null, '');
    });
  const lookups = () => probes.filter((probe) => probe === 'which turnserver').length;

  const signIns = await Promise.all([CoturnManager.availability(), CoturnManager.availability(), CoturnManager.availability()]);
  for (const availability of signIns) {
    assert.deepEqual(availability, { supported: false, reason: 'not-installed', autoInstallable: true });
  }
  assert.equal(lookups(), 1, 'every sign-in shares one probe');
  assert.equal(blocking.mock.callCount(), 0, 'and none of them waits on a process');

  installed = true;
  await CoturnManager.ensureInstalled();
  assert.deepEqual(await CoturnManager.availability(), { supported: true }, 'an installation is told at once');
  assert.equal(lookups(), 2);

  installed = false;
  assert.equal(await new CoturnManager(os.tmpdir()).start('secret'), false);
  assert.deepEqual(await CoturnManager.availability(), { supported: false, reason: 'not-installed', autoInstallable: true },
    'turning the relay on probes the host again');
  assert.equal(lookups(), 3);
});

test('a settings change and the next login describe the server in the same words (S-APP-10)', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const offer = createProtocolOffer('client');
  const owner = await f.human('Settings owner', identity(), randomUUID(), false, PROTOCOL_VERSION, offer);
  const before = asRecord(owner.auth.payload.server);
  assert.equal(before.allowSoundboard, true);
  assert.equal(before.messageDeleteUndoSeconds, SERVER_SETTING_DEFAULTS.messageDeleteUndoSeconds, 'defaults reach the snapshot');

  const changed = await owner.peer.request(MessageType.SERVER_UPDATE_SETTINGS, {
    name: 'Renamed server', maxUsers: 40, allowSoundboard: false, allowMessageEdit: false, allowEveryoneMention: false,
    showRoleBadgesToEveryone: false, messageDeleteUndoSeconds: 120, maxMessageLength: 500, dmRelayEnabled: false,
  });
  assert.equal(changed.type, MessageType.SERVER_SETTINGS_UPDATED);
  const member = await f.human('Late member', identity(), randomUUID(), false, PROTOCOL_VERSION, offer);
  const snapshot = asRecord(member.auth.payload.server);
  const keys = Object.keys(serverSettingsPayload({ ...SERVER_SETTING_DEFAULTS, id: '', name: '', passwordHash: '', createdAt: 0, maxUsers: 0 },
    { usedBytes: 0, maxTotalBytes: 0, maxFileBytes: 0 }));
  for (const key of keys) assert.deepEqual(snapshot[key], changed.payload[key], key);
  assert.equal(snapshot.name, 'Renamed server');
  assert.equal(snapshot.allowSoundboard, false);
  assert.equal(snapshot.messageDeleteUndoSeconds, 120);
});
