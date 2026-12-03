import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isPackSoundUrl, packSounds, readMutedSoundPackOffers, readPinnedSoundPack, shouldOfferSoundPack,
} from '../src/renderer/core/serverSoundPackSources';

const HASH = 'a'.repeat(64);
const BASE = 'http://10.0.0.5:3000';

test('the sounds of a server are offered once per app run, unless already in use or never to be offered again', () => {
  const offer = {
    hasPack: true, serverId: 'friends', sessionKey: 'ws://friends', mode: 'off' as const, pinnedKey: null,
    offeredThisRun: new Set<string>(), muted: [] as string[],
  };
  assert.equal(shouldOfferSoundPack(offer), true);
  assert.equal(shouldOfferSoundPack({ ...offer, hasPack: false }), false, 'a server without sounds of its own');
  assert.equal(shouldOfferSoundPack({ ...offer, mode: 'pinned', pinnedKey: 'ws://friends' }), false, 'its sounds already play');
  assert.equal(shouldOfferSoundPack({ ...offer, mode: 'off', pinnedKey: 'ws://friends' }), true, 'chosen before, but Monky sounds play now');
  assert.equal(shouldOfferSoundPack({ ...offer, mode: 'pinned', pinnedKey: 'ws://work' }), true, 'another server is in use');
  assert.equal(shouldOfferSoundPack({ ...offer, offeredThisRun: new Set(['friends']) }), false, 'once per app run');
  assert.equal(shouldOfferSoundPack({ ...offer, muted: ['friends'] }), false, 'never again for this server');
  assert.equal(shouldOfferSoundPack({ ...offer, muted: ['work'] }), true, 'never again only for the server it was asked for');
});

test('the servers never to be offered again keep only server ids, once each and within the limit', () => {
  assert.deepEqual(readMutedSoundPackOffers(['a', 'b', 'a', 7, '', 'x'.repeat(129)]), ['a', 'b']);
  assert.deepEqual(readMutedSoundPackOffers('a'), []);
  assert.equal(readMutedSoundPackOffers(Array.from({ length: 600 }, (_, index) => `id-${index}`)).length, 500);
});
test('a pack plays only the server\'s own sound addresses, resolved against that server', () => {
  const sound = (url: string) => ({ url, mimeType: 'audio/wav' as const, sizeBytes: 10 });
  assert.deepEqual(packSounds({
    join_voice: sound(`/server-sounds/${HASH}.wav`),
    leave_voice: sound(`/avatars/${HASH}.wav`),
  }, BASE), { join_voice: `${BASE}/server-sounds/${HASH}.wav` });
  assert.deepEqual(packSounds(undefined, BASE), {}, 'a server without the feature has no pack');
  assert.deepEqual(packSounds({ join_voice: sound(`/server-sounds/${HASH}.wav`) }, ''), {}, 'nor a server without an address');
  for (const url of [`${BASE}/server-sounds/${HASH}.exe`, `javascript:alert(1)//server-sounds/${HASH}.wav`,
    `${BASE}/server-sounds/${HASH}.wav?x`, `${BASE}/server-sounds/../${HASH}.wav`, `/server-sounds/${HASH}.wav`]) {
    assert.equal(isPackSoundUrl(url), false, url);
  }
});

test('a saved chosen pack keeps only what can play, and is dropped when it is not one', () => {
  assert.deepEqual(readPinnedSoundPack({
    sessionKey: 'ws://10.0.0.5:3000', serverName: 'Amigos',
    sounds: { join_voice: `${BASE}/server-sounds/${HASH}.ogg`, nope: `${BASE}/server-sounds/${HASH}.ogg`, leave_voice: 'file:///x.wav' },
  }), { sessionKey: 'ws://10.0.0.5:3000', serverName: 'Amigos', sounds: { join_voice: `${BASE}/server-sounds/${HASH}.ogg` } });
  for (const value of [null, [], 'pack', { sessionKey: '', serverName: 'x', sounds: {} }, { sessionKey: 'k', serverName: 7, sounds: {} },
    { sessionKey: 'k', serverName: 'x', sounds: [] }]) {
    assert.equal(readPinnedSoundPack(value), null, JSON.stringify(value));
  }
});
