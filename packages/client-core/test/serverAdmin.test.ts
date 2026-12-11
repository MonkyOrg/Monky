import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EVERYONE_ROLE_ID, MessageType, Permission,
  type ChannelCategory, type ChannelSummary, type IdentityBanHistoryEntry, type Role, type ServerDetails, type UserSummary,
  type VoiceParticipantState,
} from '@monky/shared';
import {
  EventBus, ServerStore, categoryOrderRequest, channelOrderRequests, channelPermissionRows, channelPermissionState,
  channelSettingsRequest, identityBanRequest, inviteTipKey, memberAdminActions, readIdentityBans, serverSettingsTabVisible,
  settingsConfirmation, turnBlockedReason, unbanRequest, withChannelPermissionState,
  type ServerStoreEvents,
} from '../src';

const person = (id: string, fields: Partial<UserSummary> = {}): UserSummary => ({ id, clientId: id, nickname: id, status: 'ONLINE', joinedAt: 1, ...fields });
const channel = (id: string, fields: Partial<ChannelSummary> = {}): ChannelSummary => ({
  id, serverId: 'server', name: id, type: 'TEXT', position: 0, createdAt: 1, botCommandsEnabled: true, isPrivate: false, allowedRoleIds: [], ...fields,
});
const category = (id: string): ChannelCategory => ({ id, serverId: 'server', name: id, position: 0, createdAt: 1, isPrivate: false, allowedRoleIds: [] });
const roles: Role[] = [
  { id: 'admin', name: 'Admin', color: null, position: 9, permissions: Permission.ADMINISTRATOR, isDefault: false },
  { id: 'auto', name: 'Membro', color: null, position: 1, permissions: 0, isDefault: true },
  { id: 'mods', name: 'Mods', color: '#ff0000', position: 3, permissions: Permission.KICK_MEMBERS, isDefault: false },
  { id: 'vip', name: 'VIP', color: '#00ff00', position: 2, permissions: 0, isDefault: false },
];

function store(me: string, features: string[] = ['afk-channel', 'identity-bans', 'channel-tree-order', 'role-grants'], extra: Partial<ServerDetails> = {}): ServerStore {
  const server = new ServerStore({ bus: new EventBus<ServerStoreEvents>() });
  const details: ServerDetails = {
    id: 'server', name: 'Casa', createdAt: 1, maxUsers: 0, members: [person('owner'), person('bia'), person('bot', { isBot: true }), person('ana')],
    voiceStates: {}, ownerId: 'owner', afkChannelId: 'afk',
    channels: [channel('geral', { categoryId: 'texto' }), channel('memes', { categoryId: 'texto' }), channel('sala', { type: 'VOICE' }),
      channel('afk', { type: 'VOICE' })],
    categories: [category('texto'), category('extra')],
    protocol: { version: 1, minimumVersion: 1, features },
    ...extra,
  };
  server.setServerDetails(details, person(me));
  server.updateRoles(roles, [{ userId: 'bia', roleIds: ['mods'] }, { userId: 'ana', roleIds: ['vip'] }], Permission.SPEAK);
  return server;
}

const voice = (userId: string, channelId: string): VoiceParticipantState => ({
  sessionId: `${userId}-device`, userId, channelId, isMuted: false, isDeafened: false, isSpeaking: false, isCameraOn: false,
  isScreenSharing: false, isSharingScreenAudio: false, serverMuted: false, serverDeafened: false,
});

test('a member card offers moderation only as far as the permissions go', () => {
  const plain = memberAdminActions(store('ana'), { user: person('bia'), isSelf: false, voiceStates: [], voiceState: undefined });
  assert.equal(plain.any, false, 'a member without permissions sees no moderation at all');

  const moderator = memberAdminActions(store('bia'), { user: person('ana'), isSelf: false, voiceStates: [], voiceState: undefined });
  assert.deepEqual({ kick: moderator.kickMember, voice: moderator.kickVoice, any: moderator.any }, { kick: true, voice: false, any: true },
    'Kick members removes from the server without a call, and from a call only when there is one');
  assert.equal(moderator.roles.length, 0, 'roles stay with whoever manages them');
  assert.equal(moderator.adminRole, null);

  const inCall = voice('ana', 'sala');
  const owner = memberAdminActions(store('owner'), { user: person('ana'), isSelf: false, voiceStates: [inCall], voiceState: inCall });
  assert.deepEqual(owner.moveTargets.map(item => item.id), ['sala'], 'nobody is moved to the AFK room by hand');
  assert.deepEqual(owner.roles.map(role => role.id), ['mods', 'vip'], 'automatic roles and Admin are not given by hand, highest first');
  assert.equal(owner.adminRole?.id, 'admin', 'only the owner promotes and demotes administrators');
  assert.equal(owner.kickVoice, true);
  assert.equal(owner.ban, true);

  const ownerOnOwner = memberAdminActions(store('owner'), { user: person('owner'), isSelf: true, voiceStates: [], voiceState: undefined });
  assert.deepEqual({ kick: ownerOnOwner.kickMember, ban: ownerOnOwner.ban, admin: ownerOnOwner.adminRole }, { kick: false, ban: false, admin: null },
    'nobody removes, bans or demotes the owner or themselves');
  const onBot = memberAdminActions(store('owner'), { user: person('bot', { isBot: true }), isSelf: false, voiceStates: [], voiceState: undefined });
  assert.deepEqual({ kick: onBot.kickMember, roles: onBot.roles.length, ban: onBot.ban }, { kick: false, roles: 0, ban: false });
});

test('saving a channel sends only what changed, and no rules while it follows its category', () => {
  const room = channel('sala', { type: 'VOICE', maxParticipants: 5, categoryId: 'extra' });
  const target = { kind: 'channel' as const, value: room };
  const unchanged = channelSettingsRequest(target, {
    name: ' sala ', categoryId: 'extra', inherited: false, overwrites: [], isPrivate: false, userLimit: 5, botCommandsEnabled: true,
  });
  assert.deepEqual(unchanged, [MessageType.CHANNEL_UPDATE, {
    channelId: 'sala', name: 'sala', categoryId: 'extra', inheritCategoryPermissions: false, botCommandsEnabled: true,
  }]);
  const rules = [{ roleId: null, allow: 0, deny: Permission.VIEW_CHANNEL }];
  const changed = channelSettingsRequest(target, {
    name: 'sala', categoryId: 'extra', inherited: false, overwrites: rules, isPrivate: true, userLimit: 0, botCommandsEnabled: false,
  });
  assert.deepEqual(changed[1], {
    channelId: 'sala', name: 'sala', categoryId: 'extra', inheritCategoryPermissions: false, maxParticipants: 0,
    botCommandsEnabled: false, permissionOverwrites: rules, isPrivate: true,
  });
  const following = channelSettingsRequest(target, {
    name: 'sala', categoryId: 'extra', inherited: true, overwrites: rules, isPrivate: true, botCommandsEnabled: true,
  });
  assert.equal('permissionOverwrites' in following[1] || 'isPrivate' in following[1], false);
  const categoryRequest = channelSettingsRequest({ kind: 'category', value: category('extra') }, {
    name: 'Extra', categoryId: null, inherited: false, overwrites: [], isPrivate: false, botCommandsEnabled: true,
  });
  assert.deepEqual(categoryRequest, [MessageType.CATEGORY_UPDATE, { categoryId: 'extra', name: 'Extra' }]);
});

test('a rule sets each permission to deny, inherit or allow, and voice permissions only where voice happens', () => {
  let rules = withChannelPermissionState([], EVERYONE_ROLE_ID, Permission.SEND_MESSAGES, 'deny');
  assert.deepEqual(rules, [{ roleId: null, allow: 0, deny: Permission.SEND_MESSAGES }], 'Everyone gains a rule of its own');
  rules = withChannelPermissionState([...rules, { roleId: 'vip', allow: 0, deny: 0 }], 'role:vip', Permission.SEND_MESSAGES, 'allow');
  assert.equal(channelPermissionState(rules[1], Permission.SEND_MESSAGES), 'allow');
  rules = withChannelPermissionState(rules, 'role:vip', Permission.SEND_MESSAGES, 'inherit');
  assert.equal(channelPermissionState(rules[1], Permission.SEND_MESSAGES), 'inherit');
  assert.deepEqual(withChannelPermissionState(rules, 'role:gone', Permission.SPEAK, 'allow'), rules, 'a target without a rule is not invented');
  const text = channelPermissionRows({ kind: 'channel', type: 'TEXT' }).map(row => row.bit);
  assert.equal(text.includes(Permission.SPEAK) || text.includes(Permission.USE_SOUNDBOARD), false);
  assert.ok(channelPermissionRows({ kind: 'category' }).some(row => row.bit === Permission.SPEAK));
});

test('moving a channel to another category moves it first, then orders it among its new neighbours', () => {
  const server = store('owner');
  assert.deepEqual(channelOrderRequests(server, 'texto', 'memes', { kind: 'channel', id: 'geral' }, false), [
    [MessageType.CHANNEL_REORDER, { categoryId: 'texto', orderedIds: ['memes', 'geral'] }],
  ]);
  const moved = channelOrderRequests(server, 'extra', 'geral', null, true);
  assert.deepEqual(moved?.[0], [MessageType.CHANNEL_UPDATE, { channelId: 'geral', categoryId: 'extra' }]);
  assert.deepEqual(moved?.[1], [MessageType.CHANNEL_REORDER, { categoryId: 'extra', orderedIds: ['geral'] }]);
  const shared = categoryOrderRequest(server, 'extra', { kind: 'category', id: 'texto' }, false);
  assert.equal(shared?.[0], MessageType.CHANNEL_REORDER, 'a shared root takes channels and categories together');
  const older = categoryOrderRequest(store('owner', ['afk-channel']), 'extra', { kind: 'category', id: 'texto' }, false);
  assert.deepEqual(older, [MessageType.CATEGORY_REORDER, { orderedIds: ['extra', 'texto'] }], 'older servers order categories alone');
});

test('a ban request needs a reason, and a temporary one a duration within the limit', () => {
  const base = { targetUserId: 'bia', reason: 'spam', showReason: true, duration: '2', unit: 'hours' as const };
  assert.equal(identityBanRequest({ ...base, permanent: true })?.durationSeconds, null);
  assert.equal(identityBanRequest({ ...base, permanent: false })?.durationSeconds, 7200);
  assert.equal(identityBanRequest({ ...base, permanent: false, duration: '0' }), null);
  assert.equal(identityBanRequest({ ...base, permanent: true, reason: '   ' }), null);
});

test('the bans list pages through the history where the server keeps it, and lists the bans in force elsewhere', async () => {
  const entry: IdentityBanHistoryEntry = {
    id: 7, publicKey: 'key', nickname: 'Bia', reason: 'spam', showReason: false, createdAt: 1, expiresAt: null,
    createdBy: null, endedAt: null, endedBy: null, status: 'active',
  };
  const sent: unknown[] = [];
  const page = await readIdentityBans(async (...message) => {
    sent.push(message);
    return { entries: [entry], nextCursor: 3 };
  }, { history: true, scope: 'all', before: 9 });
  assert.deepEqual(sent, [[MessageType.IDENTITY_BAN_HISTORY_GET, { scope: 'all', beforeId: 9 }]]);
  assert.equal(page.nextCursor, 3);
  assert.deepEqual(unbanRequest(page.rows[0]), [MessageType.IDENTITY_UNBAN, { publicKey: 'key', banId: 7 }]);
  const legacy = await readIdentityBans(async () => ({ bans: [{ publicKey: 'key', nickname: 'Bia', reason: 'spam', showReason: true, createdAt: 1, expiresAt: null }] }),
    { history: false, scope: 'active', before: null });
  assert.deepEqual(unbanRequest(legacy.rows[0]), [MessageType.IDENTITY_UNBAN, { publicKey: 'key' }]);
  await assert.rejects(readIdentityBans(async () => ({ bans: [{ publicKey: 1 }] }), { history: false, scope: 'active', before: null }));
});

test('settings with consequences for others ask first, and the relay explains why it cannot be switched on', () => {
  const sfu = store('owner', ['afk-channel'], { voiceMode: 'sfu', hasPassword: true });
  assert.equal(settingsConfirmation({ voiceMode: 'p2p' }, sfu)?.title, 'serverSettings.voiceModeDisconnectTitle');
  assert.equal(settingsConfirmation({ afkChannelEnabled: false }, sfu)?.params?.name, 'afk');
  assert.equal(settingsConfirmation({ password: null }, sfu)?.variant, 'danger');
  assert.equal(settingsConfirmation({ name: 'Nova casa' }, sfu), null);
  assert.equal(turnBlockedReason(sfu.serverDetails), 'serverSettings.turnBlockedBySfu');
  assert.equal(turnBlockedReason({ voiceMode: 'p2p', turnAvailability: { supported: false, reason: 'not-installed', autoInstallable: true } }), null);
});

test('members and roles pages go to who manages them, bans count for members', () => {
  const moderator = store('bia');
  assert.equal(serverSettingsTabVisible(moderator, 'members'), false);
  assert.equal(serverSettingsTabVisible(moderator, 'general'), true);
  const owner = store('owner');
  assert.equal(serverSettingsTabVisible(owner, 'members') && serverSettingsTabVisible(owner, 'roles') && serverSettingsTabVisible(owner, 'bots'), true);
});

test('the invitation tip follows the address picked', () => {
  assert.equal(inviteTipKey({ tls: true }), 'invite.tipTls');
  assert.equal(inviteTipKey({ type: 'lan', secure: true }), 'invite.tipSecure');
  assert.equal(inviteTipKey({ type: 'vpn' }), 'invite.tipVpn');
  assert.equal(inviteTipKey({ type: 'custom' }), 'invite.tipCustom');
});
