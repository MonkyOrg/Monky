// The soundboard on the phone with the desktop's limiter: a clip goes through it before it plays,
// as expo-audio cannot change a clip's sound while playing it.
const assert = require('node:assert/strict');
const test = require('node:test');
const { SoundboardPlayer } = require('../src/app/soundboard/player.ts');

/** The phone's side, recorded: players opened, clips sent to the limiter, scratch files and warnings. */
function phone({ limit = 6 } = {}) {
  const state = { limit, players: [], limits: [], files: new Set(), warnings: [], released: [] };
  let count = 0;
  const player = new SoundboardPlayer({
    open(uri, ended) {
      const opened = { uri, volume: -1, currentTime: 0, playing: false, removed: false, ended, play() { this.playing = true; }, remove() { this.removed = true; } };
      state.players.push(opened);
      return opened;
    },
    limit(input, output, level) {
      return new Promise((resolve, reject) => state.limits.push({
        input, output, level,
        // The native limiter writes the file, then answers.
        resolve: sound => { state.files.add(output); resolve(sound); },
        reject,
      }));
    },
    scratch() {
      const uri = `file:///cache/limited-${++count}.wav`;
      return { uri, remove: () => state.files.delete(uri) };
    },
    settings: () => ({ volume: 0.8, limit: state.limit }),
    warn: message => state.warnings.push(message),
  });
  const clip = (userId, uri) => ({ userId, userName: userId, soundName: uri, uri, release: () => state.released.push(uri) });
  return { player, state, clip };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('with the limiter on, the clip plays once limited; the meter follows it, and its files go when it ends', async () => {
  const { player, state, clip } = phone({ limit: 4 });
  player.play(clip('ana', 'file:///sounds/horn.mp3'));
  assert.equal(player.isPlaying('ana'), true, 'it counts as playing while it is prepared, so it can be stopped');
  assert.equal(state.players.length, 0, 'nothing sounds before the limiter answers');
  const [limited] = state.limits;
  assert.deepEqual([limited.input, limited.level], ['file:///sounds/horn.mp3', 4]);
  limited.resolve({ blockSeconds: 0.05, intensities: [2, 7.5, 9] });
  await settle();
  assert.equal(state.players.length, 1);
  assert.equal(state.players[0].uri, limited.output, 'it plays the limited copy');
  assert.equal(state.players[0].playing, true);
  assert.equal(state.players[0].volume, 0.8);
  assert.deepEqual(state.released, ['file:///sounds/horn.mp3'], 'the source is let go once the copy exists');
  state.players[0].currentTime = 0.06;
  assert.equal(player.intensity(), 7.5, 'the meter reads the block playing now');
  state.players[0].currentTime = 0.2;
  assert.equal(player.intensity(), null, 'past its end, nothing is read');
  state.players[0].ended();
  assert.equal(player.isPlaying('ana'), false);
  assert.equal(state.players[0].removed, true);
  assert.equal(state.files.size, 0, 'the limited copy is deleted when the clip ends');
  assert.deepEqual(state.released, ['file:///sounds/horn.mp3'], 'the source is let go only once');
});

test('a newer clip of the same person replaces one still being limited: the older never sounds', async () => {
  const { player, state, clip } = phone();
  player.play(clip('ana', 'file:///sounds/first.mp3'));
  player.play(clip('ana', 'file:///sounds/second.mp3'));
  assert.deepEqual(state.released, ['file:///sounds/first.mp3'], 'the replaced clip lets go of its source at once');
  const [first, second] = state.limits;
  second.resolve({ blockSeconds: 0.05, intensities: [1] });
  first.resolve({ blockSeconds: 0.05, intensities: [9] });
  await settle();
  assert.deepEqual(state.players.map(opened => opened.uri), [second.output], 'only the newer clip plays');
  assert.deepEqual([...state.files], [second.output], 'the older one’s copy, written after it was replaced, is deleted');
  assert.deepEqual(player.list().map(playing => playing.soundName), ['file:///sounds/second.mp3']);
});

test('stopping a clip still being limited keeps it silent', async () => {
  const { player, state, clip } = phone();
  player.play(clip('local', 'file:///sounds/preview.mp3'));
  player.stop('local');
  assert.equal(player.isPlaying('local'), false);
  state.limits[0].resolve({ blockSeconds: 0.05, intensities: [3] });
  await settle();
  assert.equal(state.players.length, 0);
  assert.equal(state.files.size, 0);
});

test('a clip the phone cannot decode plays as it is, with the limiter off nothing waits for it', async () => {
  const { player, state, clip } = phone();
  player.play(clip('ana', 'file:///sounds/odd.ogg'));
  state.limits[0].reject(new Error('decoder'));
  await settle();
  assert.deepEqual(state.players.map(opened => opened.uri), ['file:///sounds/odd.ogg']);
  assert.equal(state.warnings.length, 1);
  assert.equal(player.intensity(), null, 'an unlimited clip has no meter reading');

  state.limit = null;
  player.play(clip('bia', 'file:///sounds/plain.mp3'));
  assert.equal(state.limits.length, 1, 'the limiter is not asked');
  assert.equal(state.players.at(-1).uri, 'file:///sounds/plain.mp3', 'it plays at once');
});
