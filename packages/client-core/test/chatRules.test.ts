import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Permission, type ChatMessage, type ProtocolFeature, type ServerDetails, type UserSummary } from '@monky/shared';
import { applyMention, canUndoDeletion, mentionCandidates, mentionQueryAt, messageActionRules } from '../src';

const me: UserSummary = { id: 'me', clientId: 'me', sessionId: 's', nickname: 'Ana', status: 'ONLINE', joinedAt: 1 };
const people = ['Bruno', 'Abel', 'Ana Clara'].map((nickname, index): UserSummary => ({
  id: `u${index}`, clientId: `u${index}`, sessionId: 's', nickname, status: 'ONLINE', joinedAt: 1,
}));

function server(options: { manage?: boolean; send?: boolean; features?: ProtocolFeature[]; allowEveryoneMention?: boolean } = {}) {
  const serverDetails: ServerDetails = {
    id: 'server', name: 'Casa', createdAt: 1, maxUsers: 10, channels: [], members: [me, ...people], voiceStates: {},
    allowEveryoneMention: options.allowEveryoneMention,
    protocol: { version: 1, minimumVersion: 1, features: options.features ?? [] },
  };
  return {
    currentUser: me,
    hasPermission: (permission: Permission) => permission === Permission.MANAGE_SERVER ? !!options.manage : options.send !== false,
    serverDetails,
    getMentionableUsers: () => people,
  };
}

const message = (fields: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1', channelId: 'general', userId: 'me', userNickname: 'Ana', content: 'oi', createdAt: 1, ...fields,
});

test('a mention is the name typed after an "@" at a word start, accents and emoji included', () => {
  assert.deepEqual(mentionQueryAt('olá @Jo', 7), { at: 4, query: 'Jo' });
  assert.deepEqual(mentionQueryAt('@Zoë🙂', 6), { at: 0, query: 'Zoë🙂' });
  assert.equal(mentionQueryAt('mail@host', 9), null);
  assert.equal(mentionQueryAt('@Jo e mais', 10), null);
});

test('suggestions put names starting with the query first and the channel-wide token in the reader language', () => {
  const names = (query: string, preferred: string, options = {}) => mentionCandidates(server(options), 'general', query, preferred)
    .map(entry => entry.kind === 'user' ? entry.user.nickname : `@${entry.token}`);
  assert.deepEqual(names('a', 'todos'), ['Abel', 'Ana Clara']);
  assert.deepEqual(names('br', 'todos'), ['Bruno']);
  assert.deepEqual(names('', 'todos'), ['@todos', 'Bruno', 'Abel', 'Ana Clara']);
  assert.deepEqual(names('ev', 'todos'), ['@everyone'], 'another spelling still matches');
  assert.deepEqual(names('', 'todos', { allowEveryoneMention: false }), ['Bruno', 'Abel', 'Ana Clara']);
});

test('choosing a suggestion replaces what was typed with the full name and a space', () => {
  const text = 'oi @an tudo bem';
  const mention = mentionQueryAt(text, 6);
  assert.ok(mention);
  assert.deepEqual(applyMention(text, 6, mention, { kind: 'user', user: people[2] }), { text: 'oi @Ana Clara  tudo bem', caret: 14 });
});

test('message actions follow authorship, sending permission and what the server supports', () => {
  const mine = messageActionRules(message(), server(), 'general', false);
  assert.deepEqual(mine, { react: true, reply: true, forward: true, edit: true, editPoll: false, delete: true, deleteFiles: false });
  const theirs = messageActionRules(message({ userId: 'other' }), server({ send: false }), 'general', false);
  assert.deepEqual(theirs, { react: false, reply: false, forward: true, edit: false, editPoll: false, delete: false, deleteFiles: false });
  assert.equal(messageActionRules(message(), server(), 'general', true), null, 'nothing to do before the server has it');
  assert.equal(messageActionRules(message({ content: '[[sticker:abc]]' }), server(), 'general', false)?.forward, false,
    'a sticker is sent from the picker, not forwarded');
});

test('a server manager removes the kept files of a message, where the server supports it (server-files)', () => {
  const file = (id: string, removed = false) => ({
    id, messageId: 'm1', kind: 'file' as const, url: removed ? null : `/attachments/${id}.bin`, originalName: `${id}.bin`,
    mimeType: 'application/octet-stream', sizeBytes: 1, createdAt: 1, evicted: removed, ...(removed ? { removedBy: 'admin' as const } : {}),
  });
  const withFiles = message({ userId: 'other', attachments: [file('kept'), file('gone', true)] });
  const rules = (options: Parameters<typeof server>[0]) => messageActionRules(withFiles, server(options), 'general', false)?.deleteFiles;
  assert.equal(rules({ manage: true, features: ['server-files'] }), true);
  assert.equal(rules({ manage: true }), false, 'an older server cannot remove them');
  assert.equal(rules({ features: ['server-files'] }), false, 'only whoever manages the server');
  assert.equal(messageActionRules(message({ attachments: [file('gone', true)] }), server({ manage: true, features: ['server-files'] }), 'general', false)?.deleteFiles,
    false, 'nothing left to remove');
});

test('a deletion can be undone only by who deleted it, in time, where the server supports it', () => {
  const deleted = message({ deletedAt: 10, deletedByUserId: 'me', deleteUndoUntil: 100 });
  assert.equal(canUndoDeletion(deleted, server({ features: ['message-delete-undo'] }), 50), true);
  assert.equal(canUndoDeletion(deleted, server({ features: ['message-delete-undo'] }), 100), false);
  assert.equal(canUndoDeletion(deleted, server(), 50), false);
  assert.equal(canUndoDeletion({ ...deleted, deletedByUserId: 'mod' }, server({ features: ['message-delete-undo'] }), 50), false);
});
