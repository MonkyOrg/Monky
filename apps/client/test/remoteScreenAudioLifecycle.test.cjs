'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const filename = path.resolve(__dirname, '..', 'src', 'renderer', 'core', 'webrtc', 'RemoteMediaRouter.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const load = vm.runInThisContext(`(function(exports, require, AudioContext, MediaStream, document, console) { ${compiled}\n})`,
  { filename });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  const contexts = [], elements = new Set(), errors = [], logged = [];
  class Stream {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return [...this.tracks]; }
    getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio'); }
  }
  class Context {
    state = 'running';
    failures = 0;
    closeCalls = 0;
    nodes = [];
    destination = {};
    sinkId = '';
    constructor() { contexts.push(this); }
    node() {
      const node = { context: this, gain: { value: 0 }, disconnected: false,
        connect() {}, disconnect() { this.disconnected = true; } };
      this.nodes.push(node);
      return node;
    }
    createMediaStreamSource() { return this.node(); }
    createGain() { return this.node(); }
    createAnalyser() { return this.node(); }
    async setSinkId(value) { this.sinkId = value; }
    async close() {
      this.closeCalls++;
      if (this.failures-- > 0) throw new Error('modeled output close failure');
      this.state = 'closed';
    }
  }
  const document = {
    body: { appendChild(element) { elements.add(element); element.isConnected = true; } },
    createElement(tag) {
      assert.equal(tag, 'audio');
      const attributes = new Map();
      return { srcObject: null, isConnected: false, paused: true, readyState: 4, currentTime: 0,
        pause() { this.paused = true; }, async play() { this.paused = false; },
        setAttribute: (name, value) => attributes.set(name, value), hasAttribute: name => attributes.has(name),
        remove() { elements.delete(this); this.isConnected = false; } };
    },
  };
  const exports = {};
  load(exports, name => {
    if (name.endsWith('settingsStore')) return { settingsStore: {
      getScreenAudioVolume: () => 100, getUserVolume: () => 100, getAudioOutputDeviceId: () => 'default', outputVolume: 100,
    } };
    if (name.endsWith('voiceStore')) return { voiceStore: { getEffectiveDeafened: () => false } };
    if (name.endsWith('ClientLogService')) return { clientLog: {
      warn: (category, message, data) => logged.push({ category, message, data }),
    } };
    if (name.endsWith('audioPreferences')) return { normalizeAudioOutputId: value => value };
    if (name.endsWith('audioOutputRouting')) return {
      effectiveAudioOutput: () => 'default',
      routeToOutput: async (target, value) => {
        if (target.setSinkId) await target.setSinkId(value);
      },
    };
    assert.fail(`Unexpected dependency ${name}`);
  }, Context, Stream, document, { log() {}, warn: (...args) => errors.push(args) });
  const router = new exports.RemoteMediaRouter(() => new Map());
  const track = id => ({ id, kind: 'audio', readyState: 'live', onended: null });
  const screen = (peer, audio = track(peer)) => { router.routeScreenAudioTrack(peer, audio); return audio; };
  t.after(async () => {
    for (const context of contexts) context.failures = 0;
    router.closeAllMedia();
    await tick();
    assert.equal(elements.size, 0);
    assert.equal(router.retiringAudioContexts.size, 0);
    assert.ok(contexts.every(context => context.state === 'closed'));
    assert.ok(contexts.flatMap(context => context.nodes).every(node => node.disconnected));
  });
  return { router, contexts, elements, errors, logged, track, screen, Stream };
}

test('voice diagnostics inspect the existing graph without creating output, exposing device identifiers or measuring audio', async t => {
  const f = fixture(t);
  assert.equal(f.router.voicePlaybackSnapshot('peer').contextState, null);
  assert.equal(f.contexts.length, 0, 'taking a diagnostic cannot create an audio context');
  const track = { ...f.track('mic'), muted: false, enabled: true };
  f.router.ensureVoiceAudioElement('peer', new f.Stream([track]));
  await tick();
  const context = f.router.audioContexts.get('voice');
  context.sinkId = 'private-device-identifier';
  const before = context.nodes.length;
  const state = f.router.voicePlaybackSnapshot('peer');
  assert.equal(state.trackId, 'mic');
  assert.equal(state.paused, false);
  assert.equal(state.contextState, 'running');
  assert.equal(state.gain, 1);
  assert.equal(state.output, 'selected');
  assert.equal(state.preGainLevel, null, 'the diagnostic never reads the analyser itself');
  assert.equal(JSON.stringify(state).includes('private-device-identifier'), false);
  assert.equal(context.nodes.length, before);
  f.router.setDeafened(true);
  assert.equal(f.router.voicePlaybackSnapshot('peer').gain, 0);
  assert.equal(f.router.voicePlaybackSnapshot('peer').deafened, true);
  f.router.removeVoiceAudio('peer');
  assert.equal(f.router.voicePlaybackSnapshot('peer').trackId, null);
});

test('voice playback failures are persisted only for the stream that still owns the output', async t => {
  const f = fixture(t);
  const first = f.router.ensureVoiceAudioElement('peer', new f.Stream([f.track('first')]));
  first.play = async () => { throw new DOMException('private device information', 'NotAllowedError'); };
  await tick();
  assert.equal(f.logged.length, 1);
  assert.equal(f.logged[0].message, 'Voice playback failed');
  assert.equal(f.logged[0].data.trackId, 'first');
  assert.equal(f.logged[0].data.errorName, 'NotAllowedError');
  assert.equal(JSON.stringify(f.logged).includes('private device information'), false);

  let rejectOld;
  first.play = () => new Promise((resolve, reject) => { rejectOld = reject; });
  f.router.ensureVoiceAudioElement('peer', new f.Stream([f.track('old')]));
  await tick();
  first.play = async () => {};
  f.router.ensureVoiceAudioElement('peer', new f.Stream([f.track('new')]));
  rejectOld(new Error('late failure'));
  await tick();
  assert.equal(f.logged.length, 1, 'a replaced stream cannot report a failure for the new one');
});

test('the final screen closes its output context without interrupting another screen or voice', async t => {
  const f = fixture(t), first = f.screen('first'), second = f.screen('second');
  f.router.ensureVoiceAudioElement('voice', new f.Stream([f.track('microphone')]));
  await tick();
  const screenContext = f.router.audioContexts.get('screen'), voiceContext = f.router.audioContexts.get('voice');
  await f.router.cleanupScreenAudio('first', first);
  assert.equal(screenContext.closeCalls, 0);
  assert.equal(first.onended, null);
  assert.ok(f.router.getScreenAudioElement('second'));
  await f.router.cleanupScreenAudio('second', second);
  assert.equal(screenContext.state, 'closed');
  assert.equal(voiceContext.state, 'running');
  assert.equal(f.router.audioContexts.has('screen'), false);
  assert.equal(f.errors.length, 0);
});

test('failed screen context closure remains owned and retryable after its element and pipeline are gone', async t => {
  const f = fixture(t), track = f.screen('publisher');
  await tick();
  const context = f.router.audioContexts.get('screen');
  context.failures = 1;
  await assert.rejects(f.router.cleanupScreenAudio('publisher', track), /modeled output close failure/);
  assert.equal(f.router.getScreenAudioElement('publisher'), undefined);
  assert.equal(f.router.screenAudioPipelines.size, 0);
  assert.equal(f.router.retiringAudioContexts.size, 1);
  assert.equal(context.state, 'running');
  assert.equal(f.errors.length, 1);
  await f.router.cleanupScreenAudio('publisher', track);
  assert.equal(context.closeCalls, 2);
  assert.equal(context.state, 'closed');
  assert.equal(f.router.retiringAudioContexts.size, 0);
});

test('retrying an old screen output cannot remove or close its replacement track and context', async t => {
  const f = fixture(t), old = f.screen('publisher');
  await tick();
  const oldContext = f.router.audioContexts.get('screen');
  oldContext.failures = 1;
  await assert.rejects(f.router.cleanupScreenAudio('publisher', old), /modeled output close failure/);
  const replacement = f.screen('publisher', f.track('replacement'));
  await tick();
  const currentContext = f.router.audioContexts.get('screen');
  assert.notEqual(currentContext, oldContext);
  await f.router.cleanupScreenAudio('publisher', old);
  assert.equal(oldContext.state, 'closed');
  assert.equal(currentContext.state, 'running');
  assert.equal(f.router.screenAudioPipelines.get('publisher').trackId, replacement.id);
  assert.deepEqual(f.router.getScreenAudioElement('publisher').srcObject.getTracks(), [replacement]);
});

test('each application one person shares keeps its own sound until that share stops', async t => {
  const f = fixture(t), first = f.track('first-app'), second = f.track('second-app');
  f.router.routeScreenAudioTrack('publisher', first, undefined, 'share-a');
  f.router.routeScreenAudioTrack('publisher', second, undefined, 'share-b');
  await tick();
  assert.equal(f.elements.size, 2, 'The second application does not replace the first one');
  assert.deepEqual(f.router.getScreenAudioElement('publisher', 'share-a').srcObject.getTracks(), [first]);
  assert.deepEqual(f.router.getScreenAudioElement('publisher', 'share-b').srcObject.getTracks(), [second]);
  const gains = () => [...f.router.screenAudioPipelines.values()].map(pipeline => pipeline.gain.gain.value);
  // Mute and volume belong to the person, so they reach every application.
  f.router.setScreenAudioMuted('publisher', false);
  assert.deepEqual(gains(), [1, 1]);
  f.router.setScreenAudioMuted('publisher', true);
  assert.deepEqual(gains(), [0, 0]);
  const context = f.router.audioContexts.get('screen');
  await f.router.cleanupScreenAudio('publisher', second);
  assert.equal(f.router.getScreenAudioElement('publisher', 'share-b'), undefined);
  assert.deepEqual(f.router.getScreenAudioElement('publisher', 'share-a').srcObject.getTracks(), [first]);
  assert.equal(context.closeCalls, 0, 'The remaining application keeps playing');
  await f.router.cleanupScreenAudio('publisher');
  assert.equal(f.elements.size, 0);
  assert.equal(context.state, 'closed');
});

test('concurrent cleanup deduplicates closure and global teardown retries failed context ownership', async t => {
  const f = fixture(t), track = f.screen('publisher');
  await tick();
  const context = f.router.audioContexts.get('screen');
  context.failures = 1;
  const results = await Promise.allSettled([
    f.router.cleanupScreenAudio('publisher', track), f.router.cleanupScreenAudio('publisher', track),
  ]);
  assert.ok(results.every(result => result.status === 'rejected'));
  assert.equal(context.closeCalls, 1);
  assert.equal(f.router.retiringAudioContexts.size, 1);
  f.router.closeAllMedia();
  await tick();
  assert.equal(context.closeCalls, 2);
  assert.equal(context.state, 'closed');
  assert.equal(f.router.retiringAudioContexts.size, 0);
});
