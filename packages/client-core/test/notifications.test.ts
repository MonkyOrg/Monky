import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ATTENTION_CUE_MS, SYNTH_CUES, chatSoundChoices, chatSoundModeMap, globalChatSoundMode, renderCueSamples, renderCueWav,
  resolveChatSoundMode,
} from '../src';

test('a channel choice wins over its server, which wins over the app', () => {
  assert.equal(resolveChatSoundMode('none', 'all', 'all'), 'none');
  assert.equal(resolveChatSoundMode('inherit', 'mentions', 'all'), 'mentions');
  assert.equal(resolveChatSoundMode('inherit', 'inherit', globalChatSoundMode(true, true)), 'mentions');
  assert.equal(globalChatSoundMode(false, true), 'none');
  assert.deepEqual(chatSoundModeMap({ a: 'all', b: 'inherit', c: 'loud', d: 3, e: 'none' }), { a: 'all', e: 'none' });
  assert.deepEqual(chatSoundChoices('channel').map(choice => choice.mode), ['inherit', 'all', 'mentions', 'none']);
});

test('a synthesized cue renders to a playable WAV of its own length', () => {
  const sampleRate = 8000;
  const wav = renderCueWav('chat_message', sampleRate);
  const view = new DataView(wav.buffer);
  const text = (offset: number) => String.fromCharCode(...wav.slice(offset, offset + 4));
  assert.equal(text(0), 'RIFF');
  assert.equal(text(8), 'WAVE');
  assert.equal(view.getUint32(24, true), sampleRate);
  assert.equal(view.getUint32(40, true), wav.length - 44);
  // The second note of the blip ends at 0.07 + 0.1 s.
  assert.equal((wav.length - 44) / 2, Math.ceil(0.17 * sampleRate));

  const attention = renderCueSamples(SYNTH_CUES.attention, sampleRate);
  const ring = ATTENTION_CUE_MS / 1000 / 3;
  assert.equal(attention.length, Math.ceil((2 * ring + 0.16 + 0.62) * sampleRate), 'the chime rings three times');
  const loudest = attention.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
  assert.ok(loudest > 0.2 && loudest <= 1, `peak ${loudest}`);
  assert.ok(Math.abs(attention[0]) < 0.001, 'every cue starts from silence');
});
