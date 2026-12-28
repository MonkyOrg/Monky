import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS, Permission, type ServerDetails } from '@monky/shared';
import {
  encodeWav, packSoundDurationAllowed, packSoundFileName, packSoundGain, recordsLocalPreview, showsRecentSounds,
  soundboardRestriction, wavStats,
} from '../src';

const HASH = 'b'.repeat(64);

test('a WAV file tells how long it lasts and how loud it is, whatever its sample format', () => {
  const half = new Float32Array(44_100).fill(0.5);
  const sixteen = wavStats(encodeWav(half, 44_100));
  assert.ok(sixteen);
  assert.equal(Math.round(sixteen.durationMs), 1000);
  assert.ok(Math.abs(sixteen.rms - 0.5) < 0.001);

  // A stereo float WAV with a LIST chunk before its data: 0.25 s at 8 kHz, every sample at -0.2.
  const frames = 2000;
  const bytes = new Uint8Array(12 + 24 + 12 + 8 + frames * 2 * 4);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, value: string) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  ascii(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 3, true); view.setUint16(22, 2, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 8000 * 8, true); view.setUint16(32, 8, true); view.setUint16(34, 32, true);
  ascii(36, 'LIST'); view.setUint32(40, 4, true); ascii(44, 'INFO');
  ascii(48, 'data'); view.setUint32(52, frames * 8, true);
  for (let index = 0; index < frames * 2; index++) view.setFloat32(56 + index * 4, -0.2, true);
  const float = wavStats(bytes);
  assert.ok(float);
  assert.equal(Math.round(float.durationMs), 250);
  assert.ok(Math.abs(float.rms - 0.2) < 0.0001);

  assert.equal(wavStats(new TextEncoder().encode('ID3 not a wav at all')), null, 'an MP3 is left to the platform');
  assert.equal(wavStats(encodeWav(new Float32Array(0), 44_100)), null, 'a WAV without samples');
});

test('a pack sound is only brought down when loud, within the length a pack allows', () => {
  assert.equal(packSoundGain(0.05), 1, 'a quiet sound is never raised');
  assert.equal(packSoundGain(0.4), 0.25);
  assert.equal(packSoundGain(Number.NaN), 1);
  assert.equal(packSoundDurationAllowed(LIMITS.SERVER_SOUND_MAX_DURATION_MS), true);
  assert.equal(packSoundDurationAllowed(LIMITS.SERVER_SOUND_MAX_DURATION_MS + 1), false);
  assert.equal(packSoundDurationAllowed(0), false);
  assert.equal(packSoundDurationAllowed(Number.NaN), false);
  assert.equal(packSoundFileName(`http://10.0.0.5:3000/server-sounds/${HASH}.wav`), `${HASH}.wav`);
  assert.equal(packSoundFileName(`http://10.0.0.5:3000/elsewhere/${HASH}.wav`), null, 'only a server sound address names a cached file');
});

function soundboardStore(options: { allow?: boolean; server?: boolean; channels?: Record<string, boolean>; recent?: boolean } = {}) {
  const serverDetails: ServerDetails = {
    id: 'server', name: 'Casa', createdAt: 1, maxUsers: 0, members: [], voiceStates: {}, channels: [],
    allowSoundboard: options.allow ?? true, afkChannelId: 'afk', recentSoundCacheEnabled: options.recent ?? true,
    protocol: { version: 1, minimumVersion: 1, features: ['afk-channel', 'recent-sounds'] },
  };
  return {
    serverDetails,
    hasPermission: (permission: Permission, channelId?: string | null) => permission === Permission.USE_SOUNDBOARD
      && (channelId ? options.channels?.[channelId] ?? options.server ?? true : options.server ?? true),
  };
}

test('the soundboard says why sounds do not reach a call, in the order the server checks', () => {
  const call = { channelId: 'sala', permissionMuted: false };
  assert.equal(soundboardRestriction(soundboardStore(), call), null);
  assert.equal(soundboardRestriction(soundboardStore(), null), null, 'out of a call: a local preview');
  assert.equal(soundboardRestriction(soundboardStore({ allow: false }), call), 'soundboard.disabledByAdmin');
  assert.equal(soundboardRestriction(soundboardStore({ server: false }), call), 'soundboard.noPermission');
  assert.equal(soundboardRestriction(soundboardStore({ channels: { sala: false } }), call), 'soundboard.noChannelPermission');
  assert.equal(soundboardRestriction(soundboardStore({ channels: { sala: false } }), null), null, 'only the call channel denies it');
  assert.equal(soundboardRestriction(soundboardStore(), { ...call, permissionMuted: true }), 'soundboard.noSpeakPermission');
  assert.equal(soundboardRestriction(soundboardStore(), { channelId: 'afk', permissionMuted: true }), 'afk.muted');
});

test('recent sounds show where the server keeps them, and a preview joins them only with the soundboard allowed', () => {
  assert.equal(showsRecentSounds(soundboardStore().serverDetails), true);
  assert.equal(showsRecentSounds(soundboardStore({ recent: false }).serverDetails), false);
  assert.equal(showsRecentSounds(null), false);
  assert.equal(recordsLocalPreview(soundboardStore()), true);
  assert.equal(recordsLocalPreview(soundboardStore({ allow: false })), false);
  assert.equal(recordsLocalPreview(soundboardStore({ server: false })), false);
  assert.equal(recordsLocalPreview(soundboardStore({ recent: false })), false);
});
