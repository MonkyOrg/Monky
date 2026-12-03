import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  LIMITS, MIN_CLIENT_PROTOCOL, MessageType, PROTOCOL_FEATURES, PROTOCOL_VERSION, ProtocolErrorCode, serverSoundMimeTypeOf,
} from '@monky/shared';
import { ServerSoundPackService } from './application/services/ServerSoundPackService';
import { createFixture, identity, record } from './testFixtures/bots';

/** A sound whose bytes say WAV, distinct per `seed`. */
function wav(seed: number, size = 64): Buffer {
  const bytes = Buffer.alloc(size, seed);
  bytes.write('RIFF', 0, 'ascii');
  bytes.write('WAVE', 8, 'ascii');
  return bytes;
}

function nameOf(url: unknown): string {
  assert.equal(typeof url, 'string');
  return path.basename(String(url));
}

test('the format of a pack sound is read from its bytes', () => {
  assert.equal(serverSoundMimeTypeOf(wav(1)), 'audio/wav');
  assert.equal(serverSoundMimeTypeOf(Buffer.from('OggS\0\0', 'latin1')), 'audio/ogg');
  assert.equal(serverSoundMimeTypeOf(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0])), 'audio/webm');
  assert.equal(serverSoundMimeTypeOf(Buffer.from('ID3\x04', 'latin1')), 'audio/mpeg');
  assert.equal(serverSoundMimeTypeOf(Buffer.from([0xff, 0xfb, 0x90])), 'audio/mpeg');
  // AAC in ADTS shares the frame sync but not the layer, and is not accepted as MP3.
  assert.equal(serverSoundMimeTypeOf(Buffer.from([0xff, 0xf1, 0x50])), null);
  assert.equal(serverSoundMimeTypeOf(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')), null);
});

test('a manager replaces app sounds for every member that negotiated the pack, and only for them', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Owner');
  const member = await f.human('Member');
  const legacy = await f.human('Legacy', identity(), undefined, false, PROTOCOL_VERSION, {
    minimumVersion: MIN_CLIENT_PROTOCOL, features: PROTOCOL_FEATURES.filter(feature => feature !== 'server-sound-pack'),
  });
  assert.deepEqual(record(owner.auth.payload.server).soundPack, {}, 'an empty pack is told at login');
  assert.equal(record(legacy.auth.payload.server).soundPack, undefined, 'an app without the feature never sees it');

  const sound = wav(7);
  const memberStart = member.peer.messages.length;
  const legacyStart = legacy.peer.messages.length;
  const updated = await owner.peer.request(MessageType.SERVER_SOUND_SET,
    { sound: 'join_voice', mimeType: 'audio/wav', audioBase64: sound.toString('base64') });
  assert.equal(updated.type, MessageType.SERVER_SOUND_PACK_UPDATED);
  const pack = record(record(updated.payload).soundPack);
  const joinVoice = record(pack.join_voice);
  assert.deepEqual(Object.keys(pack), ['join_voice']);
  assert.equal(joinVoice.mimeType, 'audio/wav');
  assert.equal(joinVoice.sizeBytes, sound.length);
  const broadcast = await member.peer.wait(message => message.type === MessageType.SERVER_SOUND_PACK_UPDATED, memberStart);
  assert.deepEqual(broadcast.payload, updated.payload);

  const file = f.serverSounds.file(nameOf(joinVoice.url));
  assert.ok(file, 'the pack address names a file the server serves');
  assert.deepEqual(fs.readFileSync(file.filePath), sound);
  assert.equal(file.mimeType, 'audio/wav');

  // Anyone signing in afterwards receives the pack with the server.
  const late = await f.human('Late');
  assert.deepEqual(record(late.auth.payload.server).soundPack, pack);

  await member.peer.error(MessageType.SERVER_SOUND_SET,
    { sound: 'leave_voice', mimeType: 'audio/wav', audioBase64: sound.toString('base64') }, ProtocolErrorCode.PERMISSION_DENIED);
  await legacy.peer.error(MessageType.SERVER_SOUND_REMOVE, { sound: 'join_voice' }, ProtocolErrorCode.FEATURE_REQUIRES_UPDATE);
  await owner.peer.barrier();
  assert.equal(legacy.peer.messages.slice(legacyStart).some(message => message.type === MessageType.SERVER_SOUND_PACK_UPDATED), false);

  const removed = await owner.peer.request(MessageType.SERVER_SOUND_REMOVE, { sound: 'join_voice' });
  assert.deepEqual(removed.payload, { soundPack: {} });
  assert.equal(f.serverSounds.file(nameOf(joinVoice.url)), null, 'a sound nobody plays is no longer served');
});

test('only a sound whose bytes are what it claims, within the limit, is accepted', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const owner = await f.human('Owner');
  const set = (payload: object) => owner.peer.error(MessageType.SERVER_SOUND_SET, payload, ProtocolErrorCode.BAD_REQUEST);
  const sound = wav(3).toString('base64');

  await set({ sound: 'join_voice', mimeType: 'audio/mpeg', audioBase64: sound });
  await set({ sound: 'join_voice', mimeType: 'audio/wav', audioBase64: Buffer.from('not audio at all').toString('base64') });
  await set({ sound: 'join_voice', mimeType: 'audio/wav', audioBase64: `${sound.slice(0, -4)}====` });
  await set({ sound: 'unknown_cue', mimeType: 'audio/wav', audioBase64: sound });
  await set({ sound: 'join_voice', mimeType: 'audio/aac', audioBase64: sound });
  await set({ sound: 'join_voice', mimeType: 'audio/wav', audioBase64: wav(3, LIMITS.MAX_SERVER_SOUND_SIZE + 3).toString('base64') });
  assert.deepEqual(f.serverSounds.pack(), {});
});

test('the pack survives a restart, shares the file of identical sounds and recovers from a corrupt index', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const sounds = f.serverSounds;
  const sound = wav(9);
  await sounds.set('mic_mute', 'audio/wav', sound);
  const pack = await sounds.set('mic_unmute', 'audio/wav', sound);
  assert.equal(pack.mic_mute?.url, pack.mic_unmute?.url, 'the same bytes are kept once');
  await sounds.set('mic_mute', 'audio/wav', wav(10));
  assert.ok(sounds.file(nameOf(pack.mic_unmute?.url)), 'a file still played by another cue stays');

  const reopened = new ServerSoundPackService(f.dataDir);
  assert.deepEqual(await reopened.initialize(), { recoveredCorruptIndex: false });
  assert.deepEqual(reopened.pack(), sounds.pack());

  const root = path.join(f.dataDir, 'server-sounds');
  // A write cut short left part of a sound under its hash name, and its temporary file.
  const retried = wav(11);
  const blob = path.join(root, `${createHash('sha256').update(retried).digest('hex')}.wav`);
  fs.writeFileSync(blob, retried.subarray(0, 20));
  fs.writeFileSync(`${blob}.123.${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}.tmp`, retried.subarray(0, 10));
  await sounds.set('attention', 'audio/wav', retried);
  assert.deepEqual(fs.readFileSync(blob), retried, 'sending the same sound again stores it whole');
  assert.deepEqual(fs.readdirSync(root).filter(name => name.endsWith('.tmp')), [], 'and nothing half written stays behind');

  fs.writeFileSync(path.join(root, 'index.json'), '{not json');
  const recovered = new ServerSoundPackService(f.dataDir);
  assert.deepEqual(await recovered.initialize(), { recoveredCorruptIndex: true });
  assert.deepEqual(recovered.pack(), {});
  assert.deepEqual(fs.readdirSync(root).filter(name => /\.wav$/u.test(name)), [], 'files nothing refers to are removed');
});
