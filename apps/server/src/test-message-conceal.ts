import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  MESSAGE_CONCEALED_NOTICE, MIN_CLIENT_PROTOCOL, MessageType, PROTOCOL_VERSION, ProtocolErrorCode, createProtocolOffer,
} from '@monky/shared';
import { createFixture, identity, record, records, text } from './testFixtures/bots';

const legacyOffer = {
  minimumVersion: MIN_CLIENT_PROTOCOL,
  features: createProtocolOffer('client').features.filter(feature => feature !== 'message-conceal'),
};

async function setup(t: TestContext) {
  const f = await createFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Conceal owner');
  const member = await f.human('Conceal member');
  const reader = await f.human('Conceal reader');
  const legacyIdentity = identity();
  const legacy = await f.human('Legacy reader', legacyIdentity, randomUUID(), false, PROTOCOL_VERSION, legacyOffer);
  t.mock.method(f.rateLimiter, 'checkLimit', () => true);
  const channelId = text(records(record(owner.auth.payload.server).channels).find(channel => channel.type === 'TEXT')?.id);
  const history = async (who: typeof owner, messageId: unknown) => {
    const page = await who.peer.request(MessageType.CHAT_LOAD_HISTORY, { channelId });
    const message = records(page.payload.messages).find(entry => entry.id === messageId);
    assert.ok(message);
    return message;
  };
  return { f, owner, member, reader, legacy, channelId, history };
}

test('a hidden message keeps its content for current apps, never quotes it, and reaches older apps as a notice', async t => {
  const { member, reader, legacy, channelId, history } = await setup(t);
  const marker = legacy.peer.messages.length;
  const sent = await member.peer.request(MessageType.CHAT_SEND, {
    channelId, content: 'The butler did it', conceal: { reason: 'spoiler' },
  });
  assert.equal(sent.type, MessageType.CHAT_MESSAGE, JSON.stringify(sent.payload));
  assert.deepEqual(sent.payload.concealed, { reason: 'spoiler' });

  const live = await legacy.peer.wait(message => message.type === MessageType.CHAT_MESSAGE && message.payload.id === sent.payload.id, marker);
  assert.equal(live.payload.content, MESSAGE_CONCEALED_NOTICE);
  assert.equal('concealed' in live.payload, false);

  const current = await history(reader, sent.payload.id);
  assert.equal(current.content, 'The butler did it');
  assert.deepEqual(current.concealed, { reason: 'spoiler' });
  assert.equal((await history(legacy, sent.payload.id)).content, MESSAGE_CONCEALED_NOTICE);

  const reply = await reader.peer.request(MessageType.CHAT_SEND, { channelId, content: 'No way', replyToMessageId: sent.payload.id });
  assert.equal(record(reply.payload.reply).content, '');
  assert.equal(record(reply.payload.reply).concealed, true);
  const legacyReply = await history(legacy, reply.payload.id);
  assert.equal(legacyReply.content, 'No way');
  assert.equal(record(legacyReply.reply).content, MESSAGE_CONCEALED_NOTICE);

  const search = await legacy.peer.request(MessageType.CHAT_SEARCH, { query: 'butler', channelIds: [channelId] });
  assert.equal(JSON.stringify(search.payload.messages).includes('butler did it'), false);

  const edited = await member.peer.request(MessageType.CHAT_EDIT, { channelId, messageId: sent.payload.id, content: 'The cook did it' });
  assert.deepEqual(record(edited.payload.message).concealed, { reason: 'spoiler' }, 'Editing keeps it hidden');
});

test('an older app is refused instead of publishing openly, and its author still reads their own hidden message', async t => {
  const { owner, legacy, channelId, history } = await setup(t);
  await legacy.peer.error(MessageType.CHAT_SEND, { channelId, content: 'x', conceal: {} }, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  const sent = await legacy.peer.request(MessageType.CHAT_SEND, { channelId, content: 'my own words' });
  const hidden = await owner.peer.request(MessageType.CHAT_CONCEAL, { channelId, messageId: sent.payload.id, conceal: { text: 'Final do filme' } });
  assert.deepEqual(record(hidden.payload.message).concealed, { text: 'Final do filme', byModerator: true });
  assert.equal((await history(legacy, sent.payload.id)).content, 'my own words');
});

test('authors hide and show their own messages; only a moderator reverses what a moderator hid', async t => {
  const { owner, member, reader, channelId, history } = await setup(t);
  const sent = await member.peer.request(MessageType.CHAT_SEND, { channelId, content: 'open message' });
  const conceal = (value: unknown) => ({ channelId, messageId: sent.payload.id, conceal: value });

  await reader.peer.error(MessageType.CHAT_CONCEAL, conceal({}), ProtocolErrorCode.PERMISSION_DENIED);
  await member.peer.error(MessageType.CHAT_CONCEAL, conceal({ reason: 'spoiler', text: 'both' }), ProtocolErrorCode.BAD_REQUEST);
  const own = await member.peer.request(MessageType.CHAT_CONCEAL, conceal({}));
  assert.equal(own.type, MessageType.CHAT_MESSAGE_UPDATED);
  assert.deepEqual(record(own.payload.message).concealed, {});
  const shown = await member.peer.request(MessageType.CHAT_CONCEAL, conceal(null));
  assert.equal('concealed' in record(shown.payload.message), false);

  await owner.peer.request(MessageType.CHAT_CONCEAL, conceal({ reason: 'sensitive' }));
  await member.peer.error(MessageType.CHAT_CONCEAL, conceal(null), ProtocolErrorCode.PERMISSION_DENIED);
  await member.peer.error(MessageType.CHAT_CONCEAL, conceal({ reason: 'surprise' }), ProtocolErrorCode.PERMISSION_DENIED);

  const deleted = record((await member.peer.request(MessageType.CHAT_DELETE, { channelId, messageId: sent.payload.id })).payload.message);
  assert.equal('concealed' in deleted, false);
  await member.peer.error(MessageType.CHAT_CONCEAL, conceal({}), ProtocolErrorCode.BAD_REQUEST);
  await member.peer.request(MessageType.CHAT_RESTORE, {
    channelId, messageId: sent.payload.id, deletedAt: deleted.deletedAt, revision: deleted.revision,
  });
  assert.deepEqual((await history(reader, sent.payload.id)).concealed, { reason: 'sensitive', byModerator: true },
    'Undoing a deletion does not publish what was hidden');
});

test('a forum post created hidden shows neither its text nor its image in the list', async t => {
  const { owner, member } = await setup(t);
  const forum = record((await owner.peer.request(MessageType.CHANNEL_CREATE, { name: 'theories', type: 'FORUM' })).payload.channel);
  const id = randomUUID();
  const saved = await member.peer.request(MessageType.FORUM_CREATE_POST, {
    id, channelId: forum.id, title: 'My theory', content: 'It was all a dream', conceal: { reason: 'spoiler' },
  });
  assert.deepEqual(record(saved.payload.message).concealed, { reason: 'spoiler' });
  const listed = async () => record(records((await owner.peer.request(MessageType.FORUM_LIST, { channelId: forum.id })).payload.posts)[0]);
  assert.deepEqual([(await listed()).preview, (await listed()).concealed], ['', true]);
  await member.peer.request(MessageType.CHAT_CONCEAL, { channelId: id, messageId: record(saved.payload.message).id, conceal: null });
  assert.deepEqual([(await listed()).preview, 'concealed' in await listed()], ['It was all a dream', false]);
});