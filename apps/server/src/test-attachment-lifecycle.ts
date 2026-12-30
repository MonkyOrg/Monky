import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_PERMISSIONS, LIMITS, MessageType, Permission, ProtocolErrorCode, SERVER_FILES_LIMITS } from '@monky/shared';
import { AttachmentService } from './application/services/AttachmentService';
import { createHttpRequestListener } from './infrastructure/http/HttpRouter';
import { attachmentRoutes } from './infrastructure/http/attachmentRoutes';
import { AttachmentStorageService } from './infrastructure/security/AttachmentStorageService';
import { createApprovedBotFixture, record, records, text, type Received } from './testFixtures/bots';

type Fixture = Awaited<ReturnType<typeof createApprovedBotFixture>>;

interface StoredAttachment {
  id: string;
  filename: string;
  filePath: string;
}

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

/** What an upload leaves: the file under attachments/ and a pending row. */
async function storeAttachment(
  f: Fixture, userId: string, channelId: string,
  { name = 'photo.png', sizeBytes = PNG_BYTES.length, createdAt = Date.now() }: { name?: string; sizeBytes?: number; createdAt?: number } = {},
): Promise<StoredAttachment> {
  const id = randomUUID();
  const filename = `${randomUUID()}.png`;
  const filePath = path.join(f.dataDir, 'attachments', filename);
  fs.writeFileSync(filePath, PNG_BYTES);
  await f.attachmentRepo.create({
    id, messageId: null, channelId, userId, kind: 'image', filename, originalName: name, mimeType: 'image/png',
    sizeBytes, width: null, height: null, durationMs: null, evicted: false, createdAt,
  });
  return { id, filename, filePath };
}

/** Uploads a file through the service, as the HTTP route does once the body arrived. */
async function uploadFile(f: Fixture, userId: string, channelId: string, sizeBytes: number): Promise<StoredAttachment> {
  const tempPath = new AttachmentStorageService(f.dataDir).createTempPath();
  fs.writeFileSync(tempPath, PNG_BYTES);
  const { meta } = await f.attachmentService.finalizeUpload({ tempPath, sizeBytes, userId, channelId, originalName: 'new.png' });
  assert.ok(meta);
  const [{ id, filename }] = await f.attachmentRepo.findByIds([meta.id]);
  return { id, filename, filePath: path.join(f.dataDir, 'attachments', filename) };
}

async function assertRemoved(f: Fixture, ...attachments: StoredAttachment[]): Promise<void> {
  for (const attachment of attachments) {
    assert.equal(fs.existsSync(attachment.filePath), false, `${attachment.filename} is still on disk`);
    assert.deepEqual(await f.attachmentRepo.findByIds([attachment.id]), [], `${attachment.id} is still listed`);
  }
}

async function assertKept(f: Fixture, ...attachments: StoredAttachment[]): Promise<void> {
  for (const attachment of attachments) {
    assert.ok(fs.existsSync(attachment.filePath), `${attachment.filename} was removed`);
    assert.equal((await f.attachmentRepo.findByIds([attachment.id])).length, 1, `${attachment.id} was removed`);
  }
}

/** Status of the public URL of an attachment, through the real download route. */
async function attachmentUrls(t: test.TestContext, f: Fixture): Promise<(filename: string) => Promise<number>> {
  const storage = new AttachmentStorageService(f.dataDir);
  const server = http.createServer(createHttpRequestListener(attachmentRoutes({
    attachments: new AttachmentService(f.attachmentRepo, f.serverRepo, storage, f.rateLimiter),
    storage,
    canUpload: async () => false,
  })));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return async (filename) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/attachments/${filename}`);
    await response.arrayBuffer();
    return response.status;
  };
}

function firstTextChannel(auth: Received): string {
  return text(records(record(auth.payload.server).channels).find((channel) => channel.type === 'TEXT')?.id);
}

test('a sent file is stored and served as the kind it holds, audio included', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const storage = new AttachmentStorageService(f.dataDir);
  const mp4 = (brand: string) => `\0\0\0\x20ftyp${brand}\0\0\0\0`;
  for (const [name, head, mimeType, extension] of [
    ['song.mp3', 'ID3\x04\0\0\0\0\0\0', 'audio/mpeg', 'mp3'],
    ['untagged.MP3', '\xff\xfb\x90\x64', 'audio/mpeg', 'mp3'],
    ['voice.ogg', 'OggS\0\x02', 'audio/ogg', 'ogg'],
    ['voice.opus', 'OggS\0\x02', 'audio/ogg', 'opus'],
    ['album.flac', 'fLaC\0\0\0\x22', 'audio/flac', 'flac'],
    ['memo.m4a', mp4('M4A '), 'audio/mp4', 'm4a'],
    ['phone.m4a', mp4('isom'), 'audio/mp4', 'm4a'],
    ['radio.aac', '\xff\xf1\x50\x80', 'audio/aac', 'aac'],
    ['call.wav', 'RIFF\0\0\0\0WAVE', 'audio/wav', 'wav'],
    // Two bytes are too little to call a file of another name audio, and a name alone proves nothing.
    ['save.dat', '\xff\xfb\x90\x64', 'application/octet-stream', 'dat'],
    ['fake.mp3', '<script>', 'application/octet-stream', 'mp3'],
  ]) {
    const { kind, ...stored } = storage.classifyHead(Buffer.from(head, 'latin1'), name);
    assert.deepEqual([kind, stored.mimeType, stored.extension], ['file', mimeType, extension], name);
  }
  assert.equal(storage.classifyHead(Buffer.from(mp4('isom'), 'latin1'), 'movie.mp4').kind, 'video');
  const filename = `${randomUUID()}.mp3`;
  fs.writeFileSync(path.join(f.dataDir, 'attachments', filename), 'ID3');
  assert.equal(storage.getFile(filename)?.mimeType, 'audio/mpeg');
});

test('a deleted message keeps its files through the undo window and loses them, and their URL, once it expires (S-APP-6)', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Attachment owner');
  const channelId = firstTextChannel(owner.auth);
  const status = await attachmentUrls(t, f);
  const kept = await storeAttachment(f, owner.id, channelId);
  const removed = await storeAttachment(f, owner.id, channelId);
  await owner.peer.request(MessageType.CHAT_SEND, { channelId, content: 'stays', attachmentIds: [kept.id] });
  const messageId = text((await owner.peer.request(MessageType.CHAT_SEND, {
    channelId, content: 'goes', attachmentIds: [removed.id],
  })).payload.id);

  const deletion = record((await owner.peer.request(MessageType.CHAT_DELETE, { channelId, messageId })).payload.message);
  await f.chatService.expireDeletedMessages();
  await assertKept(f, removed);
  const restored = await owner.peer.request(MessageType.CHAT_RESTORE, {
    channelId, messageId, deletedAt: deletion.deletedAt, revision: deletion.revision,
  });
  assert.equal(records(record(restored.payload.message).attachments).length, 1, 'undoing brings the file back');

  const final = record((await owner.peer.request(MessageType.CHAT_DELETE, { channelId, messageId })).payload.message);
  assert.equal(await status(removed.filename), 200);
  const now = t.mock.method(Date, 'now', () => Number(final.deleteUndoUntil));
  await f.chatService.expireDeletedMessages();
  now.mock.restore();

  await assertRemoved(f, removed);
  assert.equal(await status(removed.filename), 404, 'the old URL no longer serves the file');
  await assertKept(f, kept);
  assert.equal(await status(kept.filename), 200);
});

for (const foreignKeys of ['ON', 'OFF'] as const) {
  test(`deleting a channel, a forum post, a forum with its topics or the AFK room removes their files (foreign keys ${foreignKeys}, S-APP-6)`, async (t) => {
    const f = await createApprovedBotFixture();
    t.after(() => f.dispose());
    // Files must not depend on the cascade: databases from before foreign keys were enforced (S-APP-1).
    f.database.getDb().exec(`PRAGMA foreign_keys = ${foreignKeys}`);
    const owner = await f.human('Channel owner');
    const generalId = firstTextChannel(owner.auth);
    const untouched = await storeAttachment(f, owner.id, generalId);
    await owner.peer.request(MessageType.CHAT_SEND, { channelId: generalId, content: 'elsewhere', attachmentIds: [untouched.id] });

    const doomedId = text(record((await owner.peer.request(MessageType.CHANNEL_CREATE, { name: 'Doomed', type: 'TEXT' })).payload.channel).id);
    const sent = await storeAttachment(f, owner.id, doomedId);
    await owner.peer.request(MessageType.CHAT_SEND, { channelId: doomedId, content: 'bye', attachmentIds: [sent.id] });
    const pending = await storeAttachment(f, owner.id, doomedId);
    assert.equal((await owner.peer.request(MessageType.CHANNEL_DELETE, { channelId: doomedId })).type, MessageType.CHANNEL_DELETED);
    await assertRemoved(f, sent, pending);

    const forum = (await f.channelService.createChannel({ name: 'Board', type: 'FORUM' })).channel;
    assert.ok(forum);
    const postFile = await storeAttachment(f, owner.id, forum.id);
    const post = await f.forumService.create(owner.id, {
      id: randomUUID(), channelId: forum.id, title: 'Post', content: 'with a file', attachmentIds: [postFile.id],
    }, () => true);
    await f.forumService.delete(owner.id, { channelId: post.post.channelId }, () => true);
    await assertRemoved(f, postFile);

    const topicFile = await storeAttachment(f, owner.id, forum.id);
    await f.forumService.create(owner.id, {
      id: randomUUID(), channelId: forum.id, title: 'Topic', content: 'goes with the forum', attachmentIds: [topicFile.id],
    }, () => true);
    const forumPending = await storeAttachment(f, owner.id, forum.id);
    assert.equal((await f.channelService.deleteChannel(forum.id)).success, true);
    await assertRemoved(f, topicFile, forumPending);

    const afk = (await f.channelService.createAfkChannel('AFK')).channel;
    assert.ok(afk);
    const afkFile = await storeAttachment(f, owner.id, afk.id);
    assert.equal(await f.channelService.removeAfkChannel(), afk.id);
    await assertRemoved(f, afkFile);

    await assertKept(f, untouched);
  });
}

test('the startup reconciliation removes the files earlier deletions left behind (S-APP-6)', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const db = f.database.getDb();
  // The state production accumulated: deletions ran without foreign keys (S-APP-1).
  db.exec('PRAGMA foreign_keys = OFF');
  const owner = await f.human('Legacy owner');
  const channelId = firstTextChannel(owner.auth);
  const send = async (target: string, attachment: StoredAttachment): Promise<string> => {
    const sent = await f.chatService.sendMessage(owner.id, target, 'with a file', [attachment.id]);
    assert.ok(sent.success && sent.message);
    return sent.message.id;
  };

  const live = await storeAttachment(f, owner.id, channelId);
  await send(channelId, live);
  const recentUpload = await storeAttachment(f, owner.id, channelId);
  const undoable = await storeAttachment(f, owner.id, channelId);
  const undoableMessage = await send(channelId, undoable);
  assert.equal((await f.chatService.deleteMessage(owner.id, channelId, undoableMessage, true)).success, true);

  const deletedLongAgo = await storeAttachment(f, owner.id, channelId);
  await f.messageRepo.markDeleted(await send(channelId, deletedLongAgo), Date.now() - 1000);
  const undoExpired = await storeAttachment(f, owner.id, channelId);
  await f.messageRepo.markDeleted(await send(channelId, undoExpired), Date.now() - 120_000, owner.id, Date.now() - 60_000);

  const goneChannel = (await f.channelService.createChannel({ name: 'Gone', type: 'TEXT' })).channel;
  assert.ok(goneChannel);
  const goneMessage = await storeAttachment(f, owner.id, goneChannel.id);
  await send(goneChannel.id, goneMessage);
  const gonePending = await storeAttachment(f, owner.id, goneChannel.id);
  db.prepare('DELETE FROM channels WHERE id = ?').run(goneChannel.id);

  const forum = (await f.channelService.createChannel({ name: 'Old board', type: 'FORUM' })).channel;
  assert.ok(forum);
  const orphanTopic = await storeAttachment(f, owner.id, forum.id);
  await f.forumService.create(owner.id, {
    id: randomUUID(), channelId: forum.id, title: 'Orphan', content: 'outlived its forum', attachmentIds: [orphanTopic.id],
  }, () => true);
  db.prepare('DELETE FROM channels WHERE id = ?').run(forum.id);

  const strayFile = path.join(f.dataDir, 'attachments', `${randomUUID()}.png`);
  fs.writeFileSync(strayFile, PNG_BYTES);

  await new AttachmentService(f.attachmentRepo, f.serverRepo, new AttachmentStorageService(f.dataDir), f.rateLimiter).reconcile();

  await assertRemoved(f, deletedLongAgo, undoExpired, goneMessage, gonePending, orphanTopic);
  await assertKept(f, live, recentUpload, undoable);
  assert.equal(fs.existsSync(strayFile), false, 'a file without a row is still collected');
});

/** Someone who manages the server without being an administrator: private channels stay closed to them. */
async function serverManager(f: Fixture, nickname: string) {
  const manager = await f.human(nickname);
  await f.permissions.withRoleMutation(async () => {
    await f.roleRepo.create({ id: 'file-manager', name: 'File manager', color: null, position: 1,
      permissions: DEFAULT_PERMISSIONS | Permission.MANAGE_SERVER, isDefault: false, createdAt: 1 });
    await f.roleRepo.assignRole(manager.id, 'file-manager');
  });
  return manager;
}

/** Sends a message carrying `attachment` and returns its id. */
async function sendWith(owner: { peer: Fixture['peers'][number] }, channelId: string, ...attachments: StoredAttachment[]): Promise<string> {
  const sent = await owner.peer.request(MessageType.CHAT_SEND, { channelId, content: 'file', attachmentIds: attachments.map((a) => a.id) });
  assert.equal(sent.type, MessageType.CHAT_MESSAGE);
  return text(sent.payload.id);
}

function fileIds(page: Record<string, unknown>): string[] {
  return records(page.files).map((file) => text(file.id));
}

test('a manager lists the files kept in the channels they may read, by date, size or name, a page at a time (server-files)', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Files owner');
  const manager = await serverManager(f, 'Files manager');
  const member = await f.human('Files member');
  const general = firstTextChannel(owner.auth);
  const hidden = (await f.channelService.createChannel({ name: 'hidden', type: 'TEXT', isPrivate: true, allowedRoleIds: [] })).channel;
  assert.ok(hidden);

  const old = await storeAttachment(f, owner.id, general, { name: 'Relatório 100%.pdf', sizeBytes: 300, createdAt: 1000 });
  const big = await storeAttachment(f, owner.id, general, { name: 'video.mp4', sizeBytes: 900, createdAt: 2000 });
  const recent = await storeAttachment(f, owner.id, general, { name: 'foto.png', sizeBytes: 100, createdAt: 3000 });
  const secret = await storeAttachment(f, owner.id, hidden.id, { name: 'secret.png', sizeBytes: 50, createdAt: 4000 });
  const pending = await storeAttachment(f, owner.id, general, { name: 'pending.png', createdAt: 5000 });
  await sendWith(owner, general, old);
  await sendWith(owner, general, big, recent);
  await sendWith(owner, hidden.id, secret);
  const deletedMessage = await storeAttachment(f, owner.id, general, { name: 'deleted.png', createdAt: 6000 });
  const deletedId = await sendWith(owner, general, deletedMessage);
  await owner.peer.request(MessageType.CHAT_DELETE, { channelId: general, messageId: deletedId });

  const newest = (await manager.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'newest' })).payload;
  assert.deepEqual(fileIds(newest), [recent.id, big.id, old.id], 'pending uploads, deleted messages and closed channels stay out');
  assert.equal(newest.total, 3);
  assert.equal(newest.totalBytes, 1300);
  assert.equal(newest.next, undefined);
  const first = records(newest.files)[0];
  assert.equal(first.channelName, 'geral');
  assert.equal(first.uploaderName, 'Files owner');
  assert.match(text(first.url), /^\/attachments\//);
  assert.deepEqual(fileIds((await manager.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'largest' })).payload),
    [big.id, old.id, recent.id]);
  assert.deepEqual(fileIds((await manager.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'oldest', query: 'RIO 100%' })).payload),
    [old.id], 'the search ignores case and matches % literally');
  assert.deepEqual(fileIds((await manager.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'oldest', query: 'o%p' })).payload),
    [], '% is not a wildcard: "foto.png" does not match');
  assert.deepEqual(fileIds((await owner.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'oldest' })).payload),
    [old.id, big.id, recent.id, secret.id], 'who may read the closed channel lists its files');
  await member.peer.error(MessageType.SERVER_FILES_LIST, { sort: 'newest' }, ProtocolErrorCode.PERMISSION_DENIED);

  const messageId = text((await f.chatService.sendMessage(owner.id, general, 'many', [])).message?.id ?? randomUUID());
  for (let index = 0; index < SERVER_FILES_LIMITS.PAGE_SIZE; index++) {
    await f.attachmentRepo.create({
      id: `bulk-${String(index).padStart(2, '0')}`, messageId, channelId: general, userId: owner.id, kind: 'file',
      filename: `bulk-${index}.bin`, originalName: `bulk-${index}.bin`, mimeType: 'application/octet-stream',
      sizeBytes: 10, width: null, height: null, durationMs: null, evicted: false, createdAt: 2500,
    });
  }
  const pageOne = (await manager.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'oldest' })).payload;
  assert.equal(records(pageOne.files).length, SERVER_FILES_LIMITS.PAGE_SIZE);
  assert.equal(pageOne.total, SERVER_FILES_LIMITS.PAGE_SIZE + 3);
  const pageTwo = (await manager.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'oldest', after: pageOne.next })).payload;
  const listed = [...fileIds(pageOne), ...fileIds(pageTwo)];
  assert.equal(new Set(listed).size, SERVER_FILES_LIMITS.PAGE_SIZE + 3, 'files sharing a date are neither repeated nor skipped');
  assert.equal(listed.at(-1), recent.id);
  assert.equal(pageTwo.next, undefined);
  await assertKept(f, pending);
});

test('removing a file keeps its message with a placeholder that reaches whoever has it open (server-files)', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Removal owner');
  const manager = await serverManager(f, 'Removal manager');
  const member = await f.human('Removal reader');
  const general = firstTextChannel(owner.auth);
  const hidden = (await f.channelService.createChannel({ name: 'hidden', type: 'TEXT', isPrivate: true, allowedRoleIds: [] })).channel;
  assert.ok(hidden);
  const status = await attachmentUrls(t, f);
  const removed = await storeAttachment(f, owner.id, general, { name: 'remove-me.png' });
  const kept = await storeAttachment(f, owner.id, general, { name: 'keep-me.png' });
  const secret = await storeAttachment(f, owner.id, hidden.id);
  const messageId = await sendWith(owner, general, removed, kept);
  await sendWith(owner, hidden.id, secret);
  const before = (await f.chatService.loadHistory(general, 1, undefined, messageId))[0];
  const since = member.peer.messages.length;

  const answer = await manager.peer.request(MessageType.SERVER_FILES_DELETE, { ids: [removed.id, secret.id, 'missing'] });
  assert.equal(answer.type, MessageType.SERVER_FILES_DELETED);
  assert.deepEqual(answer.payload.removed, [removed.id], 'a file of a channel the manager may not read is left alone');
  assert.equal(record(answer.payload.storage).usedBytes, PNG_BYTES.length * 2);
  assert.equal(fs.existsSync(removed.filePath), false);
  assert.equal(await status(removed.filename), 404);
  await assertKept(f, kept, secret);

  const update = await member.peer.wait((message) => message.type === MessageType.CHAT_MESSAGE_UPDATED
    && record(message.payload.message).id === messageId, since);
  const message = record(update.payload.message);
  const [gone, still] = records(message.attachments);
  assert.deepEqual([gone.id, gone.url, gone.evicted, gone.removedBy, gone.originalName], [removed.id, null, true, 'admin', 'remove-me.png']);
  assert.deepEqual([still.id, still.evicted], [kept.id, false]);
  assert.ok(Number(message.revision) > Number(before.revision), 'a client keeps this state over an older copy of the message');
  assert.equal(message.content, 'file');

  const again = await manager.peer.request(MessageType.SERVER_FILES_DELETE, { ids: [removed.id] });
  assert.deepEqual(again.payload.removed, [], 'removing twice changes nothing');
  await member.peer.error(MessageType.SERVER_FILES_DELETE, { ids: [kept.id] }, ProtocolErrorCode.PERMISSION_DENIED);
  await assertKept(f, kept);
});

test('the list marks the files a full storage removes first, and the cleanup tells who has them open (server-files)', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Cleanup owner');
  const member = await f.human('Cleanup reader');
  const general = firstTextChannel(owner.auth);
  await f.serverRepo.updateServer({ maxAttachmentStorageBytes: 1000 });
  const oldest = await storeAttachment(f, owner.id, general, { sizeBytes: 100, createdAt: 1000 });
  const second = await storeAttachment(f, owner.id, general, { sizeBytes: 100, createdAt: 2000 });
  const third = await storeAttachment(f, owner.id, general, { sizeBytes: 300, createdAt: 3000 });
  const oldestMessage = await sendWith(owner, general, oldest);
  const secondMessage = await sendWith(owner, general, second);
  await sendWith(owner, general, third);

  const marks = async () => Object.fromEntries(records((await owner.peer.request(MessageType.SERVER_FILES_LIST, { sort: 'oldest' })).payload.files)
    .map((file) => [text(file.id), file.nextToRemove]));
  assert.deepEqual(await marks(), { [oldest.id]: false, [second.id]: false, [third.id]: false }, 'half full: nothing marked yet');
  const fourth = await storeAttachment(f, owner.id, general, { sizeBytes: 300, createdAt: 4000 });
  await sendWith(owner, general, fourth);
  // 800 of 1000 bytes: the cleanup frees at least the 100 above the 90% watermark, the oldest file.
  assert.deepEqual(await marks(), { [oldest.id]: true, [second.id]: false, [third.id]: false, [fourth.id]: false });

  const since = member.peer.messages.length;
  const picked = await uploadFile(f, owner.id, general, 250);
  await assertKept(f, oldest, second, third, fourth);
  assert.equal((await f.attachmentService.getStorageInfo()).usedBytes, 800, 'a file only picked is not in use yet');
  await sendWith(owner, general, picked);
  for (const [attachment, messageId] of [[oldest, oldestMessage], [second, secondMessage]] as const) {
    assert.equal(fs.existsSync(attachment.filePath), false);
    const update = await member.peer.wait((message) => message.type === MessageType.CHAT_MESSAGE_UPDATED
      && record(message.payload.message).id === messageId, since);
    const [file] = records(record(update.payload.message).attachments);
    assert.deepEqual([file.evicted, file.removedBy, file.url], [true, 'storage', null]);
  }
  await assertKept(f, third, fourth, picked);
});

test('only a message that was sent costs the oldest files, never its own nor those that can still be restored', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Room owner');
  const general = firstTextChannel(owner.auth);
  await f.serverRepo.updateServer({ maxAttachmentStorageBytes: 1000 });
  const old = await storeAttachment(f, owner.id, general, { sizeBytes: 500, createdAt: 1000 });
  const oldMessage = await sendWith(owner, general, old);

  const picked = await uploadFile(f, owner.id, general, 600);
  await owner.peer.error(MessageType.CHAT_SEND,
    { channelId: general, content: 'refused', attachmentIds: [picked.id, 'missing'] }, ProtocolErrorCode.BAD_REQUEST);
  await assertKept(f, old, picked);

  const deletion = record((await owner.peer.request(MessageType.CHAT_DELETE, { channelId: general, messageId: oldMessage })).payload.message);
  await owner.peer.error(MessageType.CHAT_SEND,
    { channelId: general, content: 'no room', attachmentIds: [picked.id] }, ProtocolErrorCode.STORAGE_FULL);
  await assertKept(f, old, picked);
  await owner.peer.request(MessageType.CHAT_RESTORE,
    { channelId: general, messageId: oldMessage, deletedAt: deletion.deletedAt, revision: deletion.revision });

  // Older than the file it replaces: a draft kept for hours must not lose its own files to the cleanup.
  const draft = await storeAttachment(f, owner.id, general, { sizeBytes: 950, createdAt: 500 });
  await sendWith(owner, general, draft);
  assert.equal(fs.existsSync(old.filePath), false);
  await assertKept(f, draft);
  assert.equal((await f.attachmentRepo.findByIds([draft.id]))[0].evicted, false);
});

test('uploads that wait for a message have a limit of their own, taken first from who is uploading', async (t) => {
  const f = await createApprovedBotFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Draft owner');
  const other = await f.human('Draft neighbour');
  const general = firstTextChannel(owner.auth);
  await f.serverRepo.updateServer({ maxAttachmentStorageBytes: 1000 });
  const now = Date.now();
  const abandoned = await storeAttachment(f, other.id, general, { sizeBytes: 10, createdAt: now - LIMITS.ATTACHMENT_PENDING_TTL_MS - 1 });
  const neighbour = await storeAttachment(f, other.id, general, { sizeBytes: 300, createdAt: now - 3000 });
  const first = await storeAttachment(f, owner.id, general, { sizeBytes: 300, createdAt: now - 2000 });
  const second = await storeAttachment(f, owner.id, general, { sizeBytes: 300, createdAt: now - 1000 });

  const third = await uploadFile(f, owner.id, general, 100);
  await assertRemoved(f, abandoned);
  await assertKept(f, neighbour, first, second, third);

  const fourth = await uploadFile(f, owner.id, general, 200);
  await assertRemoved(f, first);
  await assertKept(f, neighbour, second, third, fourth);
});
