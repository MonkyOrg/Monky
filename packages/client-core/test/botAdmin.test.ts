import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_STORAGE_LIMITS, type BotInfo } from '@monky/shared';
import {
  botCompatibilityWarning, botDeviceStorageScope, botInstallError, botListDetails, botManifestUrlError, botStorageLimitBytes, botStorageUsedPercent,
  changeBotPermission, coreText,
} from '../src';

const bot = (patch: Partial<BotInfo>): BotInfo => ({
  id: 'bot', name: 'Bot', avatarUrl: null, createdAt: 0, online: true, bound: true, ...patch,
} as BotInfo);

test('moving a permission switch never grants what the bot did not ask for', () => {
  assert.deepEqual(changeBotPermission(['commands', 'send_messages'], ['send_messages'], 'commands', true), ['commands', 'send_messages']);
  assert.deepEqual(changeBotPermission(['commands', 'send_messages'], ['commands', 'send_messages'], 'commands', false), ['send_messages']);
  assert.deepEqual(changeBotPermission(['commands'], [], 'server_storage', true), []);
  // A grant left from an older manifest goes away with the next change.
  assert.deepEqual(changeBotPermission(['commands'], ['server_storage'], 'commands', true), ['commands']);
  assert.deepEqual(changeBotPermission(['commands', 'send_messages'], [], 'all', true), ['commands', 'send_messages']);
  assert.deepEqual(changeBotPermission(['commands'], ['commands'], 'all', false), []);
  assert.deepEqual(changeBotPermission(null, ['commands'], 'all', true), []);
});

test('a manifest address is refused before the server is asked, and a silent server is explained', () => {
  assert.equal(botManifestUrlError(''), coreText('bots.manifestUrlRequired'));
  for (const url of ['bot.example', 'file:///bot.json', 'javascript:alert(1)']) assert.equal(botManifestUrlError(url), coreText('bots.manifestUrlInvalid'));
  assert.equal(botManifestUrlError('http://192.168.0.2:4100/monky-bot.json'), null);
  assert.equal(botInstallError(new Error('Timeout aguardando resposta')), coreText('bots.installTimeout'));
  assert.equal(botInstallError(new Error('Recusado')), 'Recusado');
  assert.equal(botInstallError(undefined), coreText('bots.installError'));
});

test('the list warns about a linked bot of another protocol, not about one never linked', () => {
  assert.equal(botCompatibilityWarning(bot({ requiredProtocolVersion: 9, lastProtocolVersion: 9 })), null);
  assert.equal(botCompatibilityWarning(bot({ requiredProtocolVersion: 9, lastProtocolVersion: 8 })),
    coreText('bots.compatibilityMismatch', { previous: 8, protocol: 9 }));
  // The server's own verdict wins: it knows the older protocols it still accepts.
  assert.equal(botCompatibilityWarning(bot({ requiredProtocolVersion: 9, lastProtocolVersion: 8, protocolCompatible: true })), null);
  assert.equal(botCompatibilityWarning(bot({ requiredProtocolVersion: 9 })), coreText('bots.compatibilityUnchecked', { protocol: 9 }));
  assert.equal(botCompatibilityWarning(bot({ requiredProtocolVersion: 9, bound: false })), null);
  assert.ok(botListDetails(bot({})).includes(coreText('botPermissions.reviewPending')));
});

test('a storage limit is a whole number of megabytes the server accepts', () => {
  assert.equal(botStorageLimitBytes(' 100 '), 100 * 1024 * 1024);
  for (const value of ['', ' ', '1.5', '-1', '0', 'abc', '99999999']) assert.equal(botStorageLimitBytes(value), null, value);
  assert.equal(botStorageLimitBytes(String(BOT_STORAGE_LIMITS.maxQuotaBytes / 1024 / 1024)), BOT_STORAGE_LIMITS.maxQuotaBytes);
  assert.equal(botStorageUsedPercent({ usedBytes: 300, maxBytes: 200, objectCount: 1, maxObjects: 2, level: 'full' }), 100);
});

test('data a bot keeps on the device belongs to one server, person and bot, and waits until all are known', () => {
  type Server = Parameters<typeof botDeviceStorageScope>[0];
  const server = { serverDetails: { id: 'server', name: 'Server' }, currentUser: { id: 'me' } } as Server;
  assert.deepEqual(botDeviceStorageScope(server, 'wss://example.org', 'bot', 'Bot'), {
    serverUrl: 'wss://example.org', serverId: 'server', serverName: 'Server', userId: 'me', botId: 'bot', botName: 'Bot',
  });
  assert.equal(botDeviceStorageScope(server, null, 'bot', 'Bot'), null);
  assert.equal(botDeviceStorageScope({ ...server, currentUser: null }, 'wss://example.org', 'bot', 'Bot'), null);
});
