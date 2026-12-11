import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Permission, customStatusSchema, emojiGraphemeCount, type CustomStatus, type Role, type ServerDetails, type UserSummary } from '@monky/shared';
import {
  EMOJI_CATALOG, EventBus, ServerStore, coreText, formatElapsed, memberPresenceKind, memberPresenceText, visibleCustomStatus,
  type ServerStoreEvents,
} from '../src';

const status: CustomStatus = { text: 'Codando', emoji: '💻', tag: 'DEV', color: '#5865f2', showEmoji: true, showTag: true };
const person = (fields: Partial<UserSummary> = {}): UserSummary => ({
  id: 'bia', clientId: 'bia', nickname: 'Bia', status: 'ONLINE', joinedAt: 1, ...fields,
});

test('a member shows invisible, reconnecting, away, their own status, in a call, offline or online, in that order', () => {
  const kind = (fields: Partial<UserSummary>, context: { offline?: boolean; inVoice?: boolean; reconnecting?: boolean } = {}) =>
    memberPresenceKind(person(fields), { offline: false, inVoice: false, ...context });
  assert.equal(kind({ invisible: true, brb: true }), 'invisible');
  assert.equal(kind({ brb: true }, { reconnecting: true }), 'reconnecting');
  assert.equal(kind({ brb: true, customStatus: status }, { inVoice: true }), 'brb');
  assert.equal(kind({ customStatus: status }, { inVoice: true }), 'custom');
  assert.equal(kind({}, { inVoice: true }), 'voice');
  // Offline hides "Volto já" and the custom status, so a room nobody may see gives nothing away (#401).
  assert.equal(kind({ brb: true, customStatus: status }, { offline: true }), 'offline');
  assert.equal(kind({}), 'online');
});

test('the line under a name is the status text, or what the presence is called', () => {
  assert.equal(memberPresenceText('custom', status, false), 'Codando');
  assert.equal(memberPresenceText('custom', { ...status, text: undefined }, true), coreText('main.inVoiceChannel'));
  assert.equal(memberPresenceText('brb', null, false), coreText('main.statusBrb'));
  assert.equal(memberPresenceText('offline', null, false), coreText('main.statusOffline'));
  assert.equal(visibleCustomStatus(person({ customStatus: status, brb: true })), null);
});

test('role tags show to everyone while public, otherwise only shared roles, and admins always see them all', () => {
  const me = person({ id: 'me', clientId: 'me', nickname: 'Ana' });
  const roles: Role[] = [
    { id: 'everyone', name: 'everyone', color: null, position: 0, permissions: 0, isDefault: true },
    { id: 'mods', name: 'Mods', color: '#ff0000', position: 2, permissions: 0, isDefault: false },
    { id: 'vip', name: 'VIP', color: '#00ff00', position: 1, permissions: 0, isDefault: false },
    { id: 'admin', name: 'Admin', color: null, position: 3, permissions: Permission.ADMINISTRATOR, isDefault: false },
  ];
  const store = (showRoleBadgesToEveryone: boolean, myRoles: string[]) => {
    const server = new ServerStore({ bus: new EventBus<ServerStoreEvents>() });
    const details: ServerDetails = {
      id: 'server', name: 'Casa', createdAt: 1, maxUsers: 10, channels: [], members: [me, person()], voiceStates: {},
      ownerId: 'owner', showRoleBadgesToEveryone,
    };
    server.setServerDetails(details, me);
    server.updateRoles(roles, [{ userId: 'me', roleIds: myRoles }, { userId: 'bia', roleIds: ['mods', 'vip'] }]);
    return server;
  };
  const names = (server: ServerStore) => server.badgeRoles()('bia').map(role => role.name);
  assert.deepEqual(names(store(true, [])), ['Mods', 'VIP']);
  assert.deepEqual(names(store(false, ['vip'])), ['VIP']);
  assert.deepEqual(names(store(false, ['admin'])), ['Mods', 'VIP']);
});

test('the game clock counts minutes and seconds, and hours once there are any', () => {
  assert.equal(formatElapsed(0, 5_000), '0:05');
  assert.equal(formatElapsed(0, (3600 + 2 * 60 + 9) * 1000), '1:02:09');
  assert.equal(formatElapsed(10_000, 0), '0:00');
});

test('every emoji the picker offers makes a custom status, counted as Intl.Segmenter would without needing it', () => {
  const segments = (value: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)].length;
  const emojis = EMOJI_CATALOG.flatMap(group => group.emojis.map(([emoji]) => emoji));
  assert.ok(emojis.length > 1000);
  emojis.forEach((emoji, index) => {
    assert.equal(emojiGraphemeCount(emoji), segments(emoji), emoji);
    assert.equal(customStatusSchema.safeParse({ ...status, emoji }).success, true, emoji);
    const pair = emoji + emojis[(index + 1) % emojis.length];
    assert.equal(emojiGraphemeCount(pair), segments(pair), pair);
  });
});
