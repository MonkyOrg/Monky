'use strict';

// Renderer ownership and races without devices. nativeScreenAppSmoke covers the
// actual Main/preload, captured media and DOM presentation.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const shared = require('@monky/shared');
const clientCore = require('@monky/client-core');
const rendererRoot = path.resolve(__dirname, '..', 'src', 'renderer');
// The controller and its parts under nativeScreen/ run for real; every other renderer module must be modeled.
const realModules = ['core/webrtc/NativeScreenController', 'core/webrtc/nativeScreen/', 'core/webrtc/browserScreenDecoding', 'utils/qualityProfileLimits', 'utils/inlineVideo'];
const compiledModules = new Map();
function compileRendererModule(filename) {
  let run = compiledModules.get(filename);
  if (!run) {
    const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    // Timers and crypto stay Node's globals, so mocked timers reach the controller.
    run = vm.runInThisContext(`(function(exports, require, window, document, MediaStream, navigator) { ${output}\n})`, { filename });
    compiledModules.set(filename, run);
  }
  return run;
}
/**
 * Fresh instances of `entry` (a path under src/renderer) and the real modules it imports. `models` replace
 * packages by name and renderer modules by their path under src/renderer; every module sees the same browser globals.
 */
function loadRenderer(entry, models, { window, document, MediaStream, navigator }) {
  const modules = new Map();
  const load = name => {
    if (Object.hasOwn(models, name)) return models[name];
    assert.ok(realModules.some(prefix => prefix.endsWith('/') ? name.startsWith(prefix) : name === prefix),
      `Unmodeled renderer dependency: ${name}`);
    const loaded = modules.get(name);
    if (loaded) return loaded.exports;
    const module = { exports: {} };
    modules.set(name, module);
    compileRendererModule(path.join(rendererRoot, ...name.split('/')) + '.ts')(module.exports, request => load(request.startsWith('.')
      ? path.posix.normalize(path.posix.join(path.posix.dirname(name), request)) : request), window, document, MediaStream, navigator);
    return module.exports;
  };
  return load(entry);
}
const managerFilename = path.resolve(__dirname, '..', 'src', 'renderer', 'core', 'WebRtcManager.ts');
const managerSource = ts.createSourceFile(managerFilename, fs.readFileSync(managerFilename, 'utf8'), ts.ScriptTarget.ES2022, true);
const managerClass = managerSource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'WebRtcManager');
const startMethod = managerClass?.members.find(node => ts.isMethodDeclaration(node)
  && node.name.getText(managerSource) === 'startNativeScreenShare');
assert.ok(startMethod, 'The real native source-start method must remain covered.');
// Exercise the production method without constructing unrelated device/transport owners.
const startCompiled = ts.transpileModule(`class SourceStartCore { ${startMethod.getText(managerSource)} }
exports.SourceStartCore = SourceStartCore;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const compiledStart = vm.runInThisContext(
  `(function(exports, videoService, settingsStore, nativeScreenProfile, t, MediaStream, ScreenShareUserError, createScreenShareStream) { ${startCompiled}\n})`,
  { filename: managerFilename });
/** Stands in for utils/screenShareFailure: the refusals the renderer explains itself keep their text. */
class ScreenShareUserError extends Error {}
const loadStart = (exports, videoService, settingsStore, nativeScreenProfile, t, MediaStream) =>
  compiledStart(exports, videoService, settingsStore, nativeScreenProfile, t, MediaStream, ScreenShareUserError, () => new MediaStream());
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const video = { width: 1920, height: 1080, fps: 120, maxBitrateKbps: 20000 };
const input = { shareId: 'local-screen', desktopSourceId: 'window:123:0', video, audio: true, audioBitrateKbps: 128 };
const profile = (width = 1280, height = 720, fps = 60) => ({
  ...shared.QUALITY_PRESETS.GAMING, screenWidth: width, screenHeight: height, screenFps: fps, screenBitrateKbps: 6000,
});
const cancelled = () => new DOMException('Modeled operation was cancelled.', 'AbortError');

function fixture(t, { iceServers = [], receiver = 'native', allowBrowser = false, commandResult = () => undefined, mediaRouter, capabilities = {
  capture: true, captureAudio: true, receive: true, backend: 'libobs-amf', reason: null,
} } = {}) {
  const appBus = new EventEmitter();
  const commands = [], replies = [], events = [], errors = [], captures = new Map(), participants = new Map(), captureStreams = new Map();
  const mainListeners = new Set(), presentationListeners = new Set(), networkListeners = new Set();
  const calls = new Set(), sources = new Map(), sourceIntents = new Map(), watches = new Map();
  const elements = new Map(), attached = new Map(), retired = [], stopped = [], requests = [], replyGates = new Map();
  const browsers = [];
  const toasts = [], deviceListeners = new Set();
  // Null models a renderer that cannot list device IDs: every chosen output is used as is.
  let outputDevices = null;
  const navigator = { mediaDevices: {
    async enumerateDevices() { return (outputDevices ?? []).map(deviceId => ({ kind: 'audiooutput', deviceId, label: '', groupId: '' })); },
    addEventListener(type, listener) { assert.equal(type, 'devicechange'); deviceListeners.add(listener); },
    removeEventListener(type, listener) { if (type === 'devicechange') deviceListeners.delete(listener); },
  } };
  let commandHook = async () => {}, attachHook = async () => {}, current = true, connectionId = 'connection-one';
  let diagnosticsRetired = false;
  let status = 'CONNECTED', watching = false, quality = 'source', muted = false, deafened = false, volume = 100, outputVolume = 100, announces = 0;
  let remote = { shareId: 'remote-screen', instanceId: randomUUID(), video, audio: true };
  class Stream {
    tracks = [];
    getVideoTracks() { return [...this.tracks]; }
    addTrack(track) { if (!this.tracks.includes(track)) this.tracks.push(track); }
    removeTrack(track) { this.tracks = this.tracks.filter(value => value !== track); }
  }
  class Video extends EventTarget {
    srcObject = null;
    pause() {}
    setAttribute() {}
    remove() { elements.delete(this.id); }
  }
  const emit = event => {
    const parsed = shared.nativeScreenEventSchema.parse(event);
    for (const listener of mainListeners) listener(parsed);
  };
  const api = {
    async nativeScreenCommand(value) {
      const command = shared.nativeScreenCommandSchema.parse(value);
      commands.push(command);
      const key = `${command.callId}\0${command.shareId ?? ''}`;
      const intent = Symbol();
      if (command.action === 'source-add') sourceIntents.set(key, intent);
      if (command.action === 'source-remove') { sourceIntents.delete(key); sources.delete(key); }
      if (command.action === 'watch') watches.set(key, command.presentationId);
      if (command.action === 'stop' && watches.get(key) === command.presentationId) watches.delete(key);
      if (['leave', 'leave-local'].includes(command.action)) {
        calls.delete(command.callId);
        for (const map of [sources, sourceIntents, watches])
          for (const id of map.keys()) if (id.startsWith(`${command.callId}\0`)) map.delete(id);
      }
      await commandHook(command);
      const overridden = commandResult(command);
      if (overridden !== undefined) return overridden;
      switch (command.action) {
        case 'capabilities': return { kind: 'capabilities', capabilities };
        case 'join': calls.add(command.callId); return { kind: 'ok' };
        case 'source-add': {
          if (!calls.has(command.callId) || sourceIntents.get(key) !== intent) throw cancelled();
          const source = { shareId: command.shareId, instanceId: randomUUID(), video: command.video, audio: command.audio };
          sources.set(key, source);
          return { kind: 'source', source };
        }
        case 'watch':
          if (!calls.has(command.callId) || watches.get(key) !== command.presentationId) throw cancelled();
          emit({ type: 'state', callId: command.callId, publisherSessionId: 'publisher', shareId: remote.shareId,
            sourceInstanceId: remote.instanceId, presentationId: command.presentationId, state: 'playing' });
          return { kind: 'subscription', subscriptionId: randomUUID(), presentationId: command.presentationId };
        case 'diagnostics':
          if (diagnosticsRetired) return { kind: 'diagnostics-retired' };
          return { kind: 'diagnostics', sourceInstanceId: command.sourceInstanceId,
            presentationId: command.presentationId ?? null, viewers: command.presentationId ? null : 0, endpoints: [] };
        default: return { kind: 'ok' };
      }
    },
    async nativeScreenReply(value) {
      replies.push(shared.nativeScreenReplySchema.parse(value));
      replyGates.get(value.requestId)?.resolve(value);
    },
    onNativeScreenEvent(listener) { mainListeners.add(listener); return () => mainListeners.delete(listener); },
    onNativeScreenPresentationError(listener) { presentationListeners.add(listener); return () => presentationListeners.delete(listener); },
    async attachNativeScreenPresentation(value) {
      await attachHook(value);
      const element = elements.get(value.elementId);
      assert.ok(element, 'Do not remove a presentation owner before its pending attachment retires.');
      element.srcObject = new Stream();
      attached.set(value.presentationId, element);
    },
    async attachNativeScreenPreview(value) { return api.attachNativeScreenPresentation(value); },
    async stopNativeScreenPresentation(id) {
      stopped.push(id);
      const element = attached.get(id);
      if (element) element.srcObject = null;
      attached.delete(id);
    },
  };
  const client = {
    getConnectionId: () => connectionId, getStatus: () => status, getIceServers: () => iceServers,
    onEvent(listener) { networkListeners.add(listener); return () => networkListeners.delete(listener); },
    async sendRequest(method, value) {
      requests.push({ owner: 'call-client', method, value });
      return method === shared.MessageType.NATIVE_SCREEN_SIGNAL
        ? { accepted: true, subscriptionId: value.subscriptionId } : { acknowledged: true };
    },
    // The native runtime's SFU requests go out as they came.
    relayRequest(method, value) { return this.sendRequest(method, value); },
  };
  const context = {
    client, sessionId: 'self', channelId: 'room', mode: 'p2p', isCurrent: () => current,
    announceSources: () => { announces++; },
    participants: {
      get: id => participants.get(id),
      getInVoiceChannel: channel => [...participants.values()].filter(value => value.voiceState.channelId === channel),
      setRemoteScreenStream(sessionId, shareId, stream) { participants.get(sessionId)?.remoteScreenStreams.set(shareId, stream); },
      removeRemoteScreenStream(sessionId, shareId) { participants.get(sessionId)?.remoteScreenStreams.delete(shareId); },
    },
  };
  let visibleContext = context;
  const dependencies = {
    '@monky/shared': shared,
    // The core runs for real, but for the browser receiver, which these scenarios model.
    '@monky/client-core': { ...clientCore, BrowserScreenSubscription: class {
      starts = 0;
      closes = 0;
      constructor(options) {
        assert.ok(allowBrowser, 'Native controller scenarios must not create a browser receiver.');
        this.options = options;
        browsers.push(this);
      }
      async start() { this.starts++; }
      async close() { this.closes++; }
      async setMuted() {}
    } },
    'core/EventBus': { appEvents: { on: (event, listener) => {
      appBus.on(event, listener);
      return () => appBus.removeListener(event, listener);
    }, emit: (...value) => {
      events.push(value);
      appBus.emit(...value);
      if (value[0] === 'local.screen_ended_externally') captures.delete(value[1]);
    } } },
    'core/sessionRouting': { emitOutsideRouting: run => run() },
    'core/ClientLogService': { clientLog: {
      error: (...value) => errors.push(value), warn: (...value) => errors.push(value), info: () => {},
    } },
    'core/VideoService': { videoService: {
      getNativeScreenCapture: id => captures.get(id) ?? null,
      getNativeScreenCaptures: () => [...captures.values()],
      getScreenStream: id => captureStreams.get(id) ?? null,
      updateNativeScreenCapture: capture => {
        assert.ok(captures.has(capture.source.shareId));
        captures.set(capture.source.shareId, capture);
      },
    } },
    'stores/settingsStore': { settingsStore: {
      getScreenAudioVolume: () => volume, get outputVolume() { return outputVolume; }, screenSharePreviewPauseWhenUnfocused: true,
      getScreenShareReceiver: () => receiver,
      screenEncodingStrategy: 'automatic', screenEncodingMode: 'hardware', preferredScreenCodec: 'h264',
      screenFormat: 'compatible',
    } },
    'stores/voiceStore': { voiceStore: {
      getScreenWatchers: () => watching ? [['publisher', [remote.shareId]]] : [],
      isWatchingScreen: (sessionId, shareId) => watching && sessionId === 'publisher' && shareId === remote.shareId,
      getScreenQuality: () => quality, getEffectiveDeafened: () => deafened, isScreenAudioMuted: () => muted,
    } },
    'utils/audioPreferences': { resolveAudioOutput: () => 'default' },
    i18n: { t: key => key },
    'core/screenEncoding': { acceptScreenEncoding() {} },
    'views/CopyToast': { showInfoToast: message => { toasts.push(message); } },
  };
  const exports = loadRenderer('core/webrtc/NativeScreenController', dependencies, {
    window: { api }, document: { createElement: () => new Video(), body: { append: element => elements.set(element.id, element) } },
    MediaStream: Stream, navigator,
  });
  const controller = new exports.NativeScreenController(() => visibleContext, async stream => { retired.push(stream); }, mediaRouter);
  const attachRemote = () => participants.set('publisher', { user: { sessionId: 'publisher', clientId: 'remote-client' },
    voiceState: { channelId: 'room', nativeScreenShares: [remote] }, remoteScreenStreams: new Map() });
  const local = async (selection = input) => {
    const source = await controller.addSource(selection);
    captures.set(source.shareId, { ...selection, source });
    captureStreams.set(source.shareId, new Stream());
    return source;
  };
  const emitForCall = value => emit({ callId: commands.findLast(command => command.action === 'join').callId, ...value });
  t.after(async () => {
    commandHook = async () => {};
    await controller.close();
    assert.equal(calls.size, 0);
    assert.equal(mainListeners.size + networkListeners.size + presentationListeners.size, 0);
    assert.equal(deviceListeners.size, 0, 'A retired call stops following output devices.');
    assert.equal(elements.size + attached.size, 0);
    assert.equal(appBus.listenerCount('settings.updated'), 0);
  });
  return { controller, local, captures, captureStreams, sources, commands, events, errors, replies, requests, watches, elements, stopped, retired, Stream, browsers,
    toasts,
    outputs: list => { outputDevices = list; },
    devicesChanged: () => { for (const listener of deviceListeners) listener(); },
    settings: dependencies['stores/settingsStore'].settingsStore,
    receiver: value => { receiver = value; },
    registerCapture: (stream, capture) => { captures.set(stream.id, capture); captureStreams.set(stream.id, stream); },
    mainListeners, networkListeners, context, get remote() { return remote; }, nativeScreenProfile: exports.nativeScreenProfile,
    replaceRemote: source => { remote = source; attachRemote(); },
    emit: emitForCall, announceCount: () => announces,
    retireDiagnostics: () => { diagnosticsRetired = true; },
    previewPreference: value => {
      dependencies['stores/settingsStore'].settingsStore.screenSharePreviewPauseWhenUnfocused = value;
      appBus.emit('settings.updated');
    },
    hook: callback => { commandHook = callback; }, attachHook: callback => { attachHook = callback; },
    quality: value => { quality = value; }, watching: value => { attachRemote(); watching = value; },
    audio: value => { ({ muted = muted, deafened = deafened, volume = volume, outputVolume = outputVolume } = value); },
    otherVisibleContext: () => { visibleContext = { ...context, client: { ...client, sendRequest: async () => assert.fail('Visible server used.') } }; },
    disconnected: () => {
      status = 'RECONNECTING'; connectionId = 'replacement-connection';
      for (const listener of networkListeners) listener('network.status', status);
    },
    request: (command, type = 'rpc', rpc = { method: shared.MessageType.SFU_GET_PRODUCERS, payload: { channelId: 'room' } }) => {
      const requestId = randomUUID(), gate = deferred();
      replyGates.set(requestId, gate);
      emit({ type, requestId, callId: command.callId,
        ...(type === 'rpc' ? rpc : { presentationId: randomUUID() }) });
      return gate.promise;
    },
  };
}

require('./nativeScreenPrivacyCases.cjs')({ fixture, input, profile });

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: native unavailability never starts Chromium; explicit selection allows retry`, async t => {
    const f = fixture(t, { allowBrowser: true, capabilities: {
      capture: false, captureAudio: false, receive: false, backend: null, reason: 'Runtime unavailable.',
    } });
    f.context.mode = mode;
    f.watching(true);
    await assert.rejects(f.controller.sync(), /nativeReceiverUnavailable/);
    assert.equal(f.browsers.length, 0);
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).receiver, 'native');
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'unavailable');
    assert.ok(f.errors.some(entry => entry.includes('Selected native screen receiver is unavailable; no browser fallback')));
    assert.equal(f.commands.filter(command => command.action === 'watch' || command.action === 'stop').length, 0);
    f.receiver('chromium');
    await f.controller.retry('publisher', f.remote.shareId);
    assert.equal(f.browsers.length, 1);
    assert.equal(f.browsers[0].starts, 1);
    assert.equal(f.browsers[0].options.call.mode, mode);
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).receiver, 'chromium');
  });

  test(`${mode}: Chromium is an explicit choice even when native reception is available`, async t => {
    const f = fixture(t, { receiver: 'chromium', allowBrowser: true });
    f.context.mode = mode;
    f.watching(true);
    await f.controller.sync();
    assert.equal(f.browsers.length, 1);
    assert.equal(f.commands.filter(command => command.action === 'watch' || command.action === 'capabilities').length, 0);
    f.receiver('native');
    await f.controller.sync();
    assert.equal(f.browsers[0].closes, 0, 'Saving preferences must not interrupt an active subscription.');
    await f.controller.retry('publisher', f.remote.shareId);
    assert.ok(f.browsers[0].closes > 0);
    assert.equal(f.commands.filter(command => command.action === 'watch').length, 1);
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).receiver, 'native');
  });
}

test('a codec refusal that reaches the call is reported as unsupported, not as the connection (#858)', async t => {
  const f = fixture(t, { receiver: 'chromium', allowBrowser: true });
  f.context.mode = 'sfu';
  f.watching(true);
  await f.controller.sync();
  const [browser] = f.browsers;
  browser.addProducer = async () => {
    throw Object.assign(new Error('This browser cannot consume the video/av1 screen.'), { name: 'BrowserScreenCodecError' });
  };
  const producer = { channelId: 'room', producerId: 'video-producer', producerSessionId: 'publisher', kind: 'video',
    appData: { mediaType: 'screen_video', shareId: f.remote.shareId, nativeScreen: { sourceInstanceId: f.remote.instanceId,
      pipelineId: randomUUID(), video: shared.getScreenShareProfile(f.remote.video, 'source') } } };
  for (const listener of f.networkListeners) listener(`message.${shared.MessageType.SFU_NEW_PRODUCER}`, producer);
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId)?.reason, 'unsupported');
});

test('Chromium screen audio gets the per-user volume once; the router applies the master level itself', async t => {
  const volumes = [];
  const mediaRouter = {
    routeScreenAudioTrack() {}, setScreenAudioMuted() {},
    setScreenAudioVolume: (sessionId, volume) => { volumes.push([sessionId, volume]); },
    async cleanupScreenAudio() {},
  };
  const f = fixture(t, { receiver: 'chromium', allowBrowser: true, mediaRouter });
  f.audio({ volume: 150, outputVolume: 50 });
  f.watching(true);
  await f.controller.sync();
  f.browsers[0].options.onTrack({ kind: 'audio', stop() {} });
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(volumes.at(-1), ['publisher', 150]);
  f.audio({ volume: 80, outputVolume: 200 });
  await f.controller.updateAudio();
  assert.deepEqual(volumes.at(-1), ['publisher', 80], 'The master output level must not be applied twice.');
});

for (const failure of ['capabilities', 'watch']) {
  test(`native ${failure} failure retains the native receiver on retry`, async t => {
    const f = fixture(t, { allowBrowser: true });
    f.watching(true);
    f.hook(async command => { if (command.action === failure) throw new Error('Modeled native failure.'); });
    await assert.rejects(f.controller.sync(), /Modeled native failure/);
    await assert.rejects(f.controller.retry('publisher', f.remote.shareId), /Modeled native failure/);
    assert.equal(f.browsers.length, 0);
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).receiver, 'native');
  });
}

test('shutdown quiesces SFU control producers, drains admitted commands and still answers cleanup RPCs', async t => {
  const f = fixture(t), controls = deferred();
  await f.local();
  const joined = f.commands.find(command => command.action === 'join');
  f.hook(command => command.action === 'producer-remove' ? controls.promise : Promise.resolve());
  const closed = () => {
    for (const listener of f.networkListeners)
      listener(`message.${shared.MessageType.SFU_PRODUCER_CLOSED}`, { channelId: 'room', producerId: 'retiring-producer' });
  };
  for (let count = 0; count < 4; count++) closed();
  await tick();
  assert.equal(f.commands.filter(command => command.action === 'producer-remove').length, 4);
  const preparing = f.controller.prepareShutdown();
  await tick();
  assert.equal(f.commands.some(command => command.action === 'leave'), false,
    'Main must not invalidate a call while its admitted control commands are pending.');
  for (let count = 0; count < 4; count++) closed();
  f.previewPreference(false);
  await assert.rejects(f.controller.addSource({ ...input, shareId: 'late-source' }), { name: 'AbortError' });
  const reply = await f.request(joined);
  assert.equal(reply.ok, true, 'The original network connection must still service scoped native cleanup RPCs.');
  assert.equal(f.commands.filter(command => command.action === 'producer-remove').length, 4);
  controls.resolve();
  await preparing;
  await f.controller.prepareShutdown();
  assert.equal(f.commands.filter(command => command.action === 'leave').length, 1);
  assert.equal(f.commands.some(command => command.action === 'leave-local'), false);
  assert.equal(f.mainListeners.size + f.networkListeners.size, 0);
  assert.deepEqual(f.errors, []);
});

for (const scenario of [
  { name: 'probe permission without kinds', capture: false, requiresSelectionProbe: true, kind: 'window', allowed: false },
  { name: 'explicit empty kinds', capture: false, requiresSelectionProbe: true, kinds: [], kind: 'window', allowed: false },
  { name: 'verified capture with explicit empty kinds', capture: true, kinds: [], kind: 'window', allowed: false },
  { name: 'declared window preparation', capture: false, requiresSelectionProbe: true, kinds: ['window'], kind: 'window', allowed: true },
  { name: 'declared monitor preparation', capture: false, requiresSelectionProbe: true, kinds: ['monitor'], kind: 'monitor', allowed: true },
  { name: 'declared Game preparation', capture: false, requiresSelectionProbe: true, kinds: ['game'], kind: 'game', allowed: true },
  { name: 'a different advertised kind', capture: false, requiresSelectionProbe: true, kinds: ['monitor'], kind: 'window', allowed: false },
  { name: 'verified legacy window', capture: true, kind: 'window', allowed: true },
  { name: 'legacy capabilities never imply Game', capture: true, kind: 'game', allowed: false },
  { name: 'kinds without capture or preparation permission', capture: false, kinds: ['window'], kind: 'window', allowed: false },
]) {
  test(`source-start core: ${scenario.name}`, async t => {
    const capabilities = { capture: scenario.capture, captureAudio: true, receive: true, backend: null, reason: null,
      ...(scenario.requiresSelectionProbe ? { requiresSelectionProbe: true } : {}),
      ...(scenario.kinds ? { captureKinds: scenario.kinds } : {}) };
    const f = fixture(t, { capabilities }), exports = {};
    let streams = 0;
    loadStart(exports, { getProfile: () => profile(), registerNativeScreenShare: f.registerCapture },
      {}, f.nativeScreenProfile, key => key, class extends f.Stream {
        id = randomUUID();
        constructor() { super(); streams++; }
      });
    const owner = { nativeScreens: f.controller, voiceReconnectSuspended: false };
    const id = scenario.kind === 'monitor' ? `native-monitor:${'a'.repeat(64)}` : `window:123:${'b'.repeat(64)}`;
    const starting = exports.SourceStartCore.prototype.startNativeScreenShare.call(owner, id, false, () => true, scenario.kind);
    if (!scenario.allowed) {
      await assert.rejects(starting, error => error instanceof ScreenShareUserError
        && /screenShare.nativeUnavailable/.test(error.message));
      assert.equal(streams, 0);
      assert.equal(f.commands.some(command => command.action === 'source-add' || command.action === 'join'), false);
      assert.equal(f.captures.size, 0);
      return;
    }
    const stream = await starting;
    assert.equal(streams, 1);
    const command = f.commands.find(command => command.action === 'source-add');
    assert.equal(command.captureKind, scenario.kind);
    assert.equal(command.desktopSourceId, id);
    assert.equal(command.preserveAspectRatio, true, 'Omitted per-share choices default to fit');
    assert.equal(f.captures.get(stream.id).desktopSourceId, id);
    assert.equal(f.captures.get(stream.id).preserveAspectRatio, true);
    assert.deepEqual(f.errors, []);
  });
}

for (const captureKind of ['window', 'monitor', 'game']) {
  for (const preserveAspectRatio of [false, true]) {
    test(`source-start core forwards ${captureKind} preserveAspectRatio=${preserveAspectRatio} only to the publisher`, async t => {
      const f = fixture(t, { capabilities: {
        capture: false, requiresSelectionProbe: true, captureKinds: [captureKind],
        captureAudio: true, receive: true, backend: null, reason: null,
      } }), exports = {};
      loadStart(exports, { getProfile: () => profile(), registerNativeScreenShare: f.registerCapture },
        {}, f.nativeScreenProfile, key => key, class extends f.Stream {
          id = randomUUID();
        });
      const owner = { nativeScreens: f.controller, voiceReconnectSuspended: false };
      const id = captureKind === 'monitor' ? `native-monitor:${'b'.repeat(64)}` : `window:123:${'c'.repeat(64)}`;
      const stream = await exports.SourceStartCore.prototype.startNativeScreenShare.call(
        owner, id, false, () => true, captureKind, preserveAspectRatio);
      const command = f.commands.find(command => command.action === 'source-add');
      assert.equal(command.preserveAspectRatio, preserveAspectRatio);
      assert.equal(command.captureKind, captureKind);
      assert.equal(command.desktopSourceId, id);
      const capture = f.captures.get(stream.id);
      assert.equal(capture.preserveAspectRatio, preserveAspectRatio);
      assert.equal(Object.hasOwn(capture.source, 'preserveAspectRatio'), false, 'The public descriptor does not carry publisher settings');
      assert.deepEqual(f.errors, []);
    });
  }
}

test('independent aspect-ratio choices survive quality replacement and reconnect without becoming a global preference', async t => {
  const f = fixture(t);
  await f.local({ ...input, shareId: 'fit-screen', preserveAspectRatio: true });
  await f.local({ ...input, shareId: 'stretch-screen', preserveAspectRatio: false });
  await f.controller.applyQuality(profile());
  await f.controller.close();
  await f.controller.sync();
  for (const [shareId, preserveAspectRatio] of [['fit-screen', true], ['stretch-screen', false]]) {
    const additions = f.commands.filter(command => command.action === 'source-add' && command.shareId === shareId);
    assert.equal(additions.length, 3);
    assert.ok(additions.every(command => command.preserveAspectRatio === preserveAspectRatio));
    assert.equal(f.captures.get(shareId).preserveAspectRatio, preserveAspectRatio);
    assert.equal(Object.hasOwn(f.captures.get(shareId).source, 'preserveAspectRatio'), false);
  }
});

test('omitted aspect-ratio choice remains fit through source admission, quality replacement and reconnect', async t => {
  const f = fixture(t);
  await f.local(input);
  await f.controller.applyQuality(profile());
  await f.controller.close();
  await f.controller.sync();
  const additions = f.commands.filter(command => command.action === 'source-add');
  assert.equal(additions.length, 3);
  assert.ok(additions.every(command => command.preserveAspectRatio === true));
});

for (const strategy of ['automatic', 'manual']) {
  test(`${strategy} encoding strategy and dormant/exact choices reach Main on start, profile change and reconnect`, async t => {
    const f = fixture(t);
    Object.assign(f.settings, { screenEncodingStrategy: strategy, screenEncodingMode: 'software', preferredScreenCodec: 'av1' });
    await f.local();
    await f.controller.applyQuality(profile());
    await f.controller.close();
    await f.controller.sync();
    const additions = f.commands.filter(command => command.action === 'source-add');
    assert.equal(additions.length, 3);
    for (const command of additions) {
      assert.equal(command.encodingStrategy, strategy);
      assert.equal(command.encodingMode, 'software');
      assert.equal(command.codec, 'av1');
    }
  });
}

for (const screenFormat of ['compatible', 'main']) {
  test(`the ${screenFormat} screen format reaches every source start, on the desktop as on the web (#858)`, async t => {
    const f = fixture(t);
    f.settings.screenFormat = screenFormat;
    await f.local();
    await f.controller.applyQuality(profile());
    const additions = f.commands.filter(command => command.action === 'source-add');
    assert.equal(additions.length, 2);
    for (const command of additions) assert.equal(command.screenFormat, screenFormat);
  });
}

for (const [setting, field, value] of [['preferredScreenCodec', 'codec', 'av1'], ['screenEncodingMode', 'encodingMode', 'software'],
  ['screenEncodingStrategy', 'encodingStrategy', 'manual'], ['screenFormat', 'screenFormat', 'main']]) {
  test(`changing only ${setting} replaces the share on air with the new encoding; an unchanged one stays`, async t => {
    const f = fixture(t), old = await f.local();
    await f.controller.applyQuality(profile());
    const additions = () => f.commands.filter(command => command.action === 'source-add');
    const before = f.captures.get(old.shareId).source.instanceId;
    await f.controller.applyQuality(profile());
    assert.equal(additions().length, 2, 'Same quality and encoding keep the source as is');
    f.settings[setting] = value;
    await f.controller.applyQuality(profile());
    assert.equal(additions().length, 3);
    const replacement = additions().at(-1);
    assert.equal(replacement[field], value);
    assert.equal(replacement.replacesSourceInstanceId, before);
    assert.equal(f.commands.some(command => command.action === 'source-remove'), false, 'The share never leaves the call');
    await f.controller.applyQuality(profile());
    assert.equal(additions().length, 3, 'The new encoding is remembered by the replacement');
  });
}

for (const failure of [null, 'admission', 'retirement', 'cancelled']) {
  test(`source-start audio handoff gates preview on exact old retirement (${failure ?? 'success'})`, async t => {
    const f = fixture(t, { capabilities: {
      capture: true, captureKinds: ['window', 'game', 'monitor'], captureAudio: true, receive: true,
      backend: 'libobs-amf', reason: null,
    } }), exports = {}, gate = deferred();
    const old = await f.local();
    let current = true, retireCalls = 0;
    loadStart(exports, {
      getProfile: () => profile(), registerNativeScreenShare: f.registerCapture,
      getScreenStream: id => f.captureStreams.get(id),
      stopScreenShare: id => { f.captures.delete(id); f.captureStreams.delete(id); },
    }, {}, f.nativeScreenProfile, key => key, class extends f.Stream { id = randomUUID(); });
    f.hook(async command => {
      if (failure === 'admission' && command.action === 'source-add') throw new Error('Selected monitor probe failed');
    });
    const starting = exports.SourceStartCore.prototype.startNativeScreenShare.call(
      { nativeScreens: f.controller, voiceReconnectSuspended: false },
      `native-monitor:${'a'.repeat(64)}`, true, () => current, 'monitor', false, {
        shareIds: [old.shareId],
        retirePrevious: async () => {
          retireCalls++;
          await gate.promise;
          if (failure === 'retirement') throw new Error('Old PCM capture did not retire');
          await f.controller.removeSource(old.shareId);
          f.captures.delete(old.shareId); f.captureStreams.delete(old.shareId);
        },
      });
    const checked = failure ? assert.rejects(starting,
      failure === 'cancelled' ? { name: 'AbortError' } : /probe failed|did not retire/) : starting;
    await tick();
    assert.equal(f.commands.some(command => command.action === 'preview-start'), false,
      'Replacement must never acquire PCM while the previous owner may still be active');
    assert.deepEqual(f.commands.findLast(command => command.action === 'source-add').replacesAudioShareIds, [old.shareId]);
    if (failure === 'cancelled') current = false;
    gate.resolve();
    const stream = await checked;
    assert.equal(retireCalls, failure === 'admission' ? 0 : 1);
    if (failure) {
      assert.equal(f.commands.some(command => command.action === 'preview-start'), false);
      assert.equal(f.captures.size, failure === 'cancelled' ? 0 : 1);
    } else {
      const add = f.commands.findLast(command => command.action === 'source-add');
      const remove = f.commands.findIndex(command => command.action === 'source-remove' && command.shareId === old.shareId);
      const preview = f.commands.findIndex(command => command.action === 'preview-start');
      assert.deepEqual(add.replacesAudioShareIds, [old.shareId]);
      assert.equal(add.audio, true);
      assert.ok(remove >= 0 && preview > remove);
      assert.equal(f.captures.get(stream.id).source.audio, true);
      assert.equal(f.captures.size, 1);
      f.emit({ type: 'state', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId, state: 'closed' });
      await tick();
      assert.equal(f.captures.has(stream.id), true, 'Late old source callbacks cannot retire the replacement');
    }
  });
}

test('native profile alignment is explicit and unsupported ceilings are not silently clamped', t => {
  const f = fixture(t);
  assert.equal(f.nativeScreenProfile(profile(854, 480)).width, 852);
  assert.deepEqual(f.nativeScreenProfile(profile(3840, 2160, 60)), {
    width: 3840, height: 2160, fps: 60, maxBitrateKbps: 6000,
  });
  assert.equal(f.nativeScreenProfile(profile(3840, 2160, 120)).fps, 120);
  assert.equal(f.nativeScreenProfile(profile(1920, 1080, 240)).fps, 240);
  assert.equal(f.nativeScreenProfile(profile(3840, 2160, 121)), null);
  assert.equal(f.nativeScreenProfile(profile(3840, 1080, 121)), null);
  assert.equal(f.nativeScreenProfile(profile(1920, 2160, 121)), null);
  assert.equal(f.nativeScreenProfile(profile(3844, 2160)), null);
  assert.equal(f.nativeScreenProfile(profile(1920, 1080, 241)), null);
});

test('preview preference is synchronized on join and changes without creating a remote Watch', async t => {
  const f = fixture(t);
  const source = await f.local();
  const preferences = () => f.commands.filter(command => command.action === 'preview-preferences');
  assert.equal(preferences().at(-1).pauseWhenUnfocused, true);
  f.previewPreference(false);
  await tick();
  assert.equal(preferences().at(-1).pauseWhenUnfocused, false);
  const count = preferences().length;
  f.previewPreference(false);
  await tick();
  assert.equal(preferences().length, count);
  f.emit({ type: 'preview-state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'paused' });
  assert.equal(f.controller.getLocalPreviewState(source.shareId), 'paused');
  assert.equal(f.commands.some(command => command.action === 'watch'), false);
});

test('a covered browser window is exposed to its publisher stage while it lasts, without a toast', async t => {
  const f = fixture(t);
  const source = await f.local(input);
  const event = { type: 'source-occlusion', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, occluded: true, engine: 'firefox' };
  const updates = () => f.events.filter(([type]) => type === 'native_screen.updated').length;
  const warning = () => f.controller.getLocalSourceWarning(source.shareId);
  f.emit({ ...event, sourceInstanceId: randomUUID() });
  f.emit({ ...event, publisherSessionId: 'other' });
  f.emit({ ...event, occluded: false });
  assert.equal(warning(), null);
  let before = updates();
  f.emit(event);
  assert.equal(warning(), 'covered', 'Every browser engine gets the same stage warning.');
  assert.equal(updates(), before + 1, 'The stage re-renders when the source becomes covered.');
  before = updates();
  f.emit(event);
  assert.equal(updates(), before, 'A repeated state is not a new transition.');
  before = updates();
  f.emit({ ...event, engine: 'chromium' });
  assert.equal(warning(), 'covered');
  assert.equal(updates(), before, 'The browser engine does not change the stage warning.');
  f.emit({ ...event, occluded: false });
  assert.equal(warning(), null);
  assert.equal(f.events.some(([type]) => type.startsWith('native_screen.source_') && type !== 'native_screen.source_failed'), false,
    'Covered windows are reported on the stage, never as a toast.');
  assert.equal(f.controller.getLocalPreviewState(source.shareId), 'waiting', 'Occlusion never changes the source state.');
});

test('a minimized shared window is exposed to its publisher stage and outranks a covered browser', async t => {
  const f = fixture(t);
  const source = await f.local(input);
  const event = { type: 'source-visibility', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, hidden: true };
  const warning = () => f.controller.getLocalSourceWarning(source.shareId);
  assert.equal(warning(), null);
  f.emit({ ...event, sourceInstanceId: randomUUID() });
  f.emit({ ...event, publisherSessionId: 'other' });
  f.emit({ ...event, hidden: false });
  assert.equal(warning(), null);
  f.emit({ type: 'source-occlusion', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, occluded: true, engine: 'chromium' });
  f.emit(event);
  assert.equal(warning(), 'hidden');
  f.emit({ ...event, hidden: false });
  assert.equal(warning(), 'covered');
  f.emit({ type: 'source-occlusion', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, occluded: false, engine: 'chromium' });
  assert.equal(warning(), null);
  assert.equal(f.controller.getLocalSourceWarning('missing'), null);
  assert.equal(f.events.some(([type]) => type === 'native_screen.source_hidden'), false);
  assert.equal(f.commands.some(command => command.action === 'watch'), false);
});

test('fallback notifies once and keeps Normal for quality/reconnect without replacing the current source or options', async t => {
  const f = fixture(t);
  const source = await f.local({ ...input, captureKind: 'game', preserveAspectRatio: true });
  await f.controller.attachLocalPreview(source.shareId);
  const preview = f.commands.findLast(command => command.action === 'preview-start');
  f.emit({ type: 'capture-mode', publisherSessionId: 'self', shareId: source.shareId, sourceInstanceId: source.instanceId,
    presentationId: preview.presentationId, mode: 'game' });
  f.emit({ type: 'preview-state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'playing' });
  assert.equal(f.controller.getCaptureMode('self', source.shareId), 'game');
  const before = f.commands.length;
  const event = { type: 'capture-fallback', publisherSessionId: 'self', shareId: source.shareId, sourceInstanceId: source.instanceId };
  f.emit({ ...event, sourceInstanceId: randomUUID() });
  f.emit({ ...event, publisherSessionId: 'other' });
  assert.equal(f.events.some(([type]) => type === 'native_screen.capture_fallback'), false);
  f.emit(event);
  f.emit(event);
  assert.deepEqual(f.events.filter(([type]) => type === 'native_screen.capture_fallback'),
    [['native_screen.capture_fallback', { shareId: source.shareId }]]);
  assert.equal(f.commands.length, before, 'Fallback does not remove/recreate the source or subscriptions.');
  const capture = f.captures.get(source.shareId);
  assert.equal(capture.source, source);
  assert.equal(capture.captureKind, 'window');
  assert.equal(capture.desktopSourceId, input.desktopSourceId);
  assert.equal(capture.preserveAspectRatio, true);
  assert.equal(capture.audioBitrateKbps, input.audioBitrateKbps);
  assert.equal(f.controller.getCaptureMode('self', source.shareId), null, 'A fallback attempt must await the native method report.');
  await f.controller.applyQuality(profile());
  const replacement = f.commands.findLast(command => command.action === 'source-add');
  assert.equal(replacement.captureKind, 'window');
  assert.equal(replacement.preserveAspectRatio, true);
});

test('capture badge updates are presentation/source scoped for local preview and native spectators', async t => {
  const f = fixture(t);
  const source = await f.local();
  await f.controller.attachLocalPreview(source.shareId);
  const preview = f.commands.findLast(command => command.action === 'preview-start');
  const local = { type: 'capture-mode', publisherSessionId: 'self', shareId: source.shareId, sourceInstanceId: source.instanceId,
    presentationId: preview.presentationId, mode: 'game' };
  f.emit({ ...local, presentationId: randomUUID() });
  assert.equal(f.controller.getCaptureMode('self', source.shareId), null);
  f.emit(local);
  assert.equal(f.controller.getCaptureMode('self', source.shareId), 'game',
    'Main reports the native capture method independently of local preview playback.');
  f.emit({ type: 'preview-state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'playing' });
  assert.equal(f.controller.getCaptureMode('self', source.shareId), 'game');
  f.watching(true);
  await f.controller.sync();
  const watch = f.commands.findLast(command => command.action === 'watch');
  const remote = { ...local, publisherSessionId: 'publisher', shareId: f.remote.shareId, sourceInstanceId: f.remote.instanceId,
    presentationId: watch.presentationId, mode: 'normal' };
  f.emit({ ...remote, sourceInstanceId: randomUUID() });
  f.emit({ ...remote, presentationId: randomUUID() });
  assert.equal(f.controller.getCaptureMode('publisher', f.remote.shareId), null);
  f.emit(remote);
  assert.equal(f.controller.getCaptureMode('publisher', f.remote.shareId), 'normal');
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  assert.equal(f.controller.getCaptureMode('self', source.shareId), 'game', 'Different renditions may use different methods.');
  f.emit({ type: 'preview-state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'paused' });
  assert.equal(f.controller.getCaptureMode('self', source.shareId), 'game', 'Pausing the preview does not change the confirmed capture method.');
  f.emit({ type: 'state', publisherSessionId: 'publisher', shareId: f.remote.shareId,
    sourceInstanceId: f.remote.instanceId, presentationId: watch.presentationId, state: 'closed' });
  f.emit(remote);
  assert.equal(f.controller.getCaptureMode('publisher', f.remote.shareId), null, 'Late mode metadata cannot revive a closed presentation.');
  f.watching(false);
  await f.controller.sync();
  f.emit(remote);
  assert.equal(f.controller.getCaptureMode('publisher', f.remote.shareId), null);
});

for (const mode of ['normal', 'game']) {
  test(`confirmed ${mode} capture mode survives paused or frozen previews but not a source replacement`, async t => {
    const f = fixture(t);
    const source = await f.local({ ...input, captureKind: mode === 'game' ? 'game' : 'window' });
    await f.controller.attachLocalPreview(source.shareId);
    const preview = f.commands.findLast(command => command.action === 'preview-start');
    const scope = { publisherSessionId: 'self', shareId: source.shareId, sourceInstanceId: source.instanceId };
    assert.equal(f.controller.getCaptureMode('self', source.shareId), null, 'The requested method is not a native confirmation.');
    f.emit({ ...scope, type: 'preview-state', state: 'playing' });
    f.emit({ ...scope, type: 'capture-mode', presentationId: preview.presentationId, mode });
    for (const state of ['paused', 'waiting', 'unavailable', 'playing']) {
      f.emit({ ...scope, type: 'preview-state', state });
      f.emit({ ...scope, type: 'source-visibility', hidden: true });
      assert.equal(f.controller.getCaptureMode('self', source.shareId), mode,
        `A hidden source with a ${state} preview retains its confirmed method.`);
      f.emit({ ...scope, type: 'source-visibility', hidden: false });
      f.emit({ ...scope, type: 'source-occlusion', occluded: true, engine: 'chromium' });
      assert.equal(f.controller.getCaptureMode('self', source.shareId), mode,
        `A covered source with a ${state} preview retains its confirmed method.`);
      f.emit({ ...scope, type: 'source-occlusion', occluded: false, engine: 'chromium' });
    }
    await f.controller.applyQuality(profile());
    assert.equal(f.controller.getCaptureMode('self', source.shareId), null, 'A replacement must obtain its own native confirmation.');
    f.emit({ ...scope, type: 'capture-mode', presentationId: preview.presentationId, mode });
    assert.equal(f.controller.getCaptureMode('self', source.shareId), null, 'Late metadata cannot label a replacement source.');
  });
}

for (const reason of ['capture-failed', 'source-unavailable', 'unsupported', 'capacity-exceeded']) {
  test(`remote ${reason} survives closure; retry starts a fresh presentation`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t);
    f.watching(true);
    await f.controller.sync();
    const watch = f.commands.findLast(command => command.action === 'watch');
    const scope = { type: 'state', publisherSessionId: 'publisher', shareId: f.remote.shareId,
      sourceInstanceId: f.remote.instanceId, presentationId: watch.presentationId };
    f.emit({ ...scope, state: 'unavailable', reason });
    f.emit({ ...scope, state: 'closed' });
    f.emit({ ...scope, state: 'closed' });
    if (reason === 'source-unavailable') {
      assert.deepEqual(f.controller.getWatchState('publisher', f.remote.shareId), { state: 'connecting', receiver: 'native' },
        'A retired source waits for its announced replacement before offering a retry.');
      const updates = f.events.filter(([name]) => name === 'native_screen.updated').length;
      t.mock.timers.tick(7999);
      assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'connecting');
      t.mock.timers.tick(1);
      assert.ok(f.events.filter(([name]) => name === 'native_screen.updated').length > updates,
        'The stage must be told when the replacement wait expires.');
    }
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).reason, reason);
    await f.controller.retry('publisher', f.remote.shareId);
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
    f.emit({ ...scope, state: 'closed' });
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  });
}

test('a publisher quality replacement reconnects the viewer without presenting a failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  f.watching(true);
  await f.controller.sync();
  const watch = f.commands.findLast(command => command.action === 'watch');
  const scope = { type: 'state', publisherSessionId: 'publisher', shareId: f.remote.shareId,
    sourceInstanceId: f.remote.instanceId, presentationId: watch.presentationId };
  // Main reports the retired instance before the publisher announces its replacement.
  f.emit({ ...scope, state: 'unavailable', reason: 'source-unavailable' });
  f.emit({ ...scope, state: 'closed' });
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'connecting');
  await f.controller.sync();
  assert.equal(f.commands.filter(command => command.action === 'watch').length, 1,
    'The same retired instance must not be watched again while its replacement is pending.');
  f.replaceRemote({ ...f.remote, instanceId: randomUUID() });
  await f.controller.sync();
  const replacement = f.commands.findLast(command => command.action === 'watch');
  assert.notEqual(replacement.presentationId, watch.presentationId);
  assert.ok(f.stopped.includes(watch.presentationId));
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  t.mock.timers.tick(8000);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing',
    'The retired presentation wait cannot fail its replacement.');
});

const settle = async () => { for (let index = 0; index < 20; index++) await tick(); };
const watchCommands = f => f.commands.filter(command => command.action === 'watch');
const dropWatch = (f, presentationId) => {
  const scope = { type: 'state', publisherSessionId: 'publisher', shareId: f.remote.shareId,
    sourceInstanceId: f.remote.instanceId, presentationId };
  f.emit({ ...scope, state: 'unavailable', reason: 'connection-failed' });
  f.emit({ ...scope, state: 'closed' });
};

test('a dropped connection to a still-announced source reconnects the viewer without a manual retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  f.watching(true);
  await f.controller.sync();
  const first = watchCommands(f).at(-1);
  dropWatch(f, first.presentationId);
  assert.deepEqual(f.controller.getWatchState('publisher', f.remote.shareId), { state: 'connecting', receiver: 'native' },
    'The viewer sees a reconnection instead of an error while the automatic Watch is pending.');
  t.mock.timers.tick(999);
  await settle();
  assert.equal(watchCommands(f).length, 1);
  t.mock.timers.tick(1);
  await settle();
  const second = watchCommands(f).at(-1);
  assert.equal(watchCommands(f).length, 2);
  assert.notEqual(second.presentationId, first.presentationId);
  assert.ok(f.stopped.includes(first.presentationId), 'The failed presentation is retired before its replacement.');
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  // A picture resets the attempts: a later drop reconnects after the first delay again.
  dropWatch(f, second.presentationId);
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(watchCommands(f).length, 3);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
});

test('automatic reconnection is bounded and then leaves the manual retry to the viewer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  f.watching(true);
  await f.controller.sync();
  f.hook(async command => { if (command.action === 'watch') throw new Error('Modeled native Watch failure.'); });
  dropWatch(f, watchCommands(f).at(-1).presentationId);
  for (const delay of [1000, 3000, 8000]) {
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'connecting');
    t.mock.timers.tick(delay);
    await settle();
  }
  assert.equal(watchCommands(f).length, 4, 'Exactly three automatic Watch attempts follow the original one.');
  assert.deepEqual(f.controller.getWatchState('publisher', f.remote.shareId),
    { state: 'unavailable', reason: 'connection-failed', receiver: 'native' });
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(watchCommands(f).length, 4, 'A persistent failure stops reconnecting on its own.');
  f.hook(async () => {});
  await f.controller.retry('publisher', f.remote.shareId);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
});

test('a pending automatic reconnection is abandoned when the viewer stops watching or leaves', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  f.watching(true);
  await f.controller.sync();
  dropWatch(f, watchCommands(f).at(-1).presentationId);
  f.watching(false);
  await f.controller.sync();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(watchCommands(f).length, 1, 'An ended Watch is never restarted by a stale reconnection.');
  f.watching(true);
  await f.controller.sync();
  dropWatch(f, watchCommands(f).at(-1).presentationId);
  await f.controller.close();
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(watchCommands(f).length, 2, 'A retired call cancels its pending reconnection.');
});

test('active local Game Capture errors preserve the typed code, public reason and raw diagnostics without fallback', async t => {
  const f = fixture(t);
  const source = await f.local({ ...input, captureKind: 'game' });
  const message = 'Raw native Game Capture diagnostic';
  const failure = { type: 'error', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, reason: 'capture-failed',
    code: 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE', message };
  const before = f.commands.length;
  f.emit(failure);
  await tick();
  const notices = () => f.events.filter(([type]) => type === 'native_screen.source_failed');
  assert.deepEqual(notices(), [['native_screen.source_failed', {
    reason: 'capture-failed', shareId: source.shareId, code: 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE',
  }]]);
  assert.ok(f.errors.some(value => value[2]?.error === message), 'Keep the native detail in diagnostics');
  assert.equal(f.commands.length, before, 'Error presentation must not retry, change method or source');
  f.emit({ ...failure, sourceInstanceId: randomUUID() });
  f.emit({ ...failure, publisherSessionId: 'another-publisher' });
  await tick();
  assert.equal(notices().length, 1, 'Stale or foreign errors must not reach the local sharing alert');
  const { code, ...generic } = failure;
  f.emit({ type: 'preview-state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'playing' });
  f.emit(generic);
  await tick();
  assert.deepEqual(notices()[1], ['native_screen.source_failed', { reason: 'capture-failed', shareId: source.shareId }]);
  f.emit({ type: 'preview-state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'playing' });
  f.emit({ ...generic, category: 'encoder' });
  await tick();
  assert.deepEqual(notices()[2], ['native_screen.source_failed',
    { reason: 'capture-failed', shareId: source.shareId, category: 'encoder' }]);
});

test('one failing source episode cannot queue alerts for every pipeline cleanup error', async t => {
  const f = fixture(t), source = await f.local();
  const scope = { publisherSessionId: 'self', shareId: source.shareId, sourceInstanceId: source.instanceId };
  for (let i = 0; i < 20; i++) f.emit({
    ...scope, type: 'error', reason: 'connection-failed', message: `Native cleanup diagnostic ${i}`,
  });
  await tick();
  const notices = () => f.events.filter(([type]) => type === 'native_screen.source_failed');
  assert.equal(notices().length, 1);
  assert.equal(f.errors.filter(value => value[2]?.error.startsWith('Native cleanup diagnostic')).length, 20,
    'Coalescing user notifications must preserve every native diagnostic.');
  for (let i = 0; i < 3; i++) f.emit({
    ...scope, type: 'error', reason: 'source-unavailable', message: 'The owned source closed.',
  });
  await tick();
  assert.equal(notices().length, 2, 'Expected source closure gets its own single nonblocking notification.');
  assert.equal(notices()[1][1].reason, 'source-unavailable');
  f.emit({ ...scope, type: 'preview-state', state: 'playing' });
  f.emit({ ...scope, type: 'error', reason: 'connection-failed', message: 'A later failure after recovered video.' });
  await tick();
  assert.equal(notices().length, 3, 'Confirmed video recovery must rearm notification of a new failure.');
});

test('all configured STUN/TURN URLs and credentials survive the bounded IPC grouping', async t => {
  const urls = Array.from({ length: 5 }, (_, id) => `stun:test-${id}.invalid:3478`);
  const f = fixture(t, { iceServers: [{ urls }, { urls: 'turn:relay.invalid:3478', username: 'test-user', credential: 'test-password' }] });
  await f.local();
  assert.deepEqual(f.commands.find(command => command.action === 'join').iceServers, [
    { urls: urls.slice(0, 4) }, { urls: urls.slice(4) },
    { urls: ['turn:relay.invalid:3478'], username: 'test-user', credential: 'test-password' },
  ]);
});

test('overlapping source admission and restore have a single source owner', async t => {
  const f = fixture(t), gate = deferred();
  f.hook(async command => { if (command.action === 'source-add') await gate.promise; });
  const first = f.controller.addSource(input), second = f.controller.addSource(input);
  await tick(); gate.resolve();
  assert.equal(await first, await second);
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 1);
  assert.equal(f.sources.size, 1);
});

test('two concurrent reconnect syncs cannot retire the source restored by the first', async t => {
  const f = fixture(t), gate = deferred();
  const old = { shareId: input.shareId, instanceId: randomUUID(), video, audio: true };
  f.captures.set(old.shareId, { ...input, source: old });
  f.hook(async command => { if (command.action === 'source-add') await gate.promise; });
  const first = f.controller.sync(), second = f.controller.sync();
  await tick(); gate.resolve(); await Promise.all([first, second]);
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 1);
  assert.equal(f.commands.filter(command => command.action === 'source-remove').length, 0);
  assert.notEqual(f.captures.get(old.shareId).source.instanceId, old.instanceId);
  assert.equal(f.sources.size, 1);
  assert.equal(f.announceCount(), 1);
});

test('a followed game share moves to the next window once its own hides, under the same share id (#812)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t), old = await f.local();
  const asked = [];
  let next = null;
  f.controller.followSource(old.shareId, async current => { asked.push(current); return next; }, 'game');
  const hidden = { type: 'source-visibility', publisherSessionId: 'self', shareId: old.shareId,
    sourceInstanceId: old.instanceId, hidden: true };
  // Game Capture did not work on the client's window; the match gets its own try.
  f.emit({ type: 'capture-fallback', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId });
  assert.equal(f.captures.get(old.shareId).captureKind, 'window');
  f.emit(hidden);
  f.emit(hidden);
  await settle();
  assert.deepEqual(asked, [input.desktopSourceId], 'one search, however many hide notices arrive');
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 1, 'a minimized game alone stays put');

  next = 'window:456:0';
  t.mock.timers.tick(1500);
  await settle();
  const moved = f.commands.filter(command => command.action === 'source-add').at(-1);
  assert.equal(moved.shareId, old.shareId, 'viewers keep watching the same share');
  assert.equal(moved.desktopSourceId, next);
  assert.equal(moved.captureKind, 'game');
  assert.equal(f.captures.get(old.shareId).desktopSourceId, next);
  assert.notEqual(f.captures.get(old.shareId).source.instanceId, old.instanceId);
  assert.equal(f.events.some(([type]) => type === 'local.screen_ended_externally'), false);
  assert.equal(f.announceCount(), 1);
});

test('a followed game share whose window closed waits for the next one, and ends only if none shows up (#812)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture(t), old = await f.local();
  let next = null;
  f.controller.followSource(old.shareId, async () => next, 'game');
  f.emit({ type: 'error', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId,
    reason: 'source-unavailable', message: 'gone' });
  f.emit({ type: 'state', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId, state: 'closed' });
  await settle();
  assert.equal(f.events.some(([type]) => type === 'native_screen.source_failed' || type === 'local.screen_ended_externally'), false,
    'the match closing is not the share ending while the client may still come back');
  t.mock.timers.tick(1500);
  await settle();
  next = 'window:789:0';
  t.mock.timers.tick(1500);
  await settle();
  const moved = f.commands.filter(command => command.action === 'source-add').at(-1);
  assert.equal(moved.shareId, old.shareId);
  assert.equal(moved.desktopSourceId, next);
  assert.equal(f.events.some(([type]) => type === 'local.screen_ended_externally'), false);

  const current = f.captures.get(old.shareId).source;
  next = null;
  f.emit({ type: 'state', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: current.instanceId, state: 'closed' });
  await settle();
  for (let elapsed = 0; elapsed < 6000; elapsed += 1500) {
    t.mock.timers.tick(1500);
    await settle();
  }
  assert.deepEqual(f.events.filter(([type]) => type === 'native_screen.source_failed' || type === 'local.screen_ended_externally'),
    [['native_screen.source_failed', { reason: 'source-unavailable', shareId: old.shareId }],
      ['local.screen_ended_externally', old.shareId]]);
});

test('withdrawing audio replaces the same share in place, silent, and keeps it on air', async t => {
  const f = fixture(t), old = await f.local();
  assert.equal(old.audio, true);
  await f.controller.withdrawAudio(old.shareId);
  const replacement = f.commands.filter(command => command.action === 'source-add').at(-1);
  assert.equal(replacement.shareId, old.shareId);
  assert.equal(replacement.replacesSourceInstanceId, old.instanceId);
  assert.equal(replacement.audio, false);
  assert.deepEqual(replacement.video, old.video, 'Only the audio changes');
  assert.equal(f.captures.get(old.shareId).source.audio, false);
  assert.notEqual(f.captures.get(old.shareId).source.instanceId, old.instanceId);
  assert.equal(f.commands.some(command => command.action === 'source-remove'), false, 'The share never leaves the call');
  assert.equal(f.announceCount(), 1);
  await f.controller.withdrawAudio(old.shareId);
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 2, 'A silent share has nothing to give up');
  await f.controller.applyQuality(profile());
  assert.equal(f.commands.filter(command => command.action === 'source-add').at(-1).audio, false, 'Later quality changes keep it silent');
});

test('granting audio replaces a silent share in place, audible, and keeps it on air', async t => {
  const f = fixture(t), old = await f.local();
  await f.controller.withdrawAudio(old.shareId);
  const silent = f.captures.get(old.shareId).source;
  await f.controller.grantAudio(old.shareId);
  const replacement = f.commands.filter(command => command.action === 'source-add').at(-1);
  assert.equal(replacement.shareId, old.shareId);
  assert.equal(replacement.replacesSourceInstanceId, silent.instanceId);
  assert.equal(replacement.audio, true);
  assert.deepEqual(replacement.video, silent.video, 'Only the audio changes');
  assert.equal(f.captures.get(old.shareId).source.audio, true);
  assert.equal(f.commands.some(command => command.action === 'source-remove'), false, 'The share never leaves the call');
  await f.controller.grantAudio(old.shareId);
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 3, 'An audible share has nothing to take');
  await f.controller.applyQuality(profile());
  assert.equal(f.commands.filter(command => command.action === 'source-add').at(-1).audio, true, 'Later quality changes keep its sound');
});

test('roster sync and late old Closed cannot restore or terminate a profile replacement', async t => {
  const f = fixture(t), gate = deferred(), old = await f.local();
  f.hook(async command => { if (command.action === 'source-add') await gate.promise; });
  const changing = f.controller.applyQuality(profile());
  await tick();
  const syncing = f.controller.sync();
  f.emit({ type: 'state', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId, state: 'closed' });
  await tick();
  assert.equal(f.events.filter(([type]) => type === 'local.screen_ended_externally').length, 0);
  gate.resolve(); await Promise.all([changing, syncing]);
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 2);
  assert.equal(f.commands.filter(command => command.action === 'source-remove').length, 0);
  assert.equal(f.commands.filter(command => command.action === 'source-add').at(-1).replacesSourceInstanceId, old.instanceId);
  assert.equal(f.captures.get(old.shareId).source.video.width, 1280);
  assert.equal(f.sources.size, 1);
});

test('Stop during a profile replacement prevents a queued sync from resurrecting the source', async t => {
  const f = fixture(t), gate = deferred(), old = await f.local();
  f.hook(async command => { if (command.action === 'source-remove') await gate.promise; });
  const changing = f.controller.applyQuality(profile());
  await tick();
  const syncing = f.controller.sync();
  f.captures.delete(old.shareId);
  let retired = false;
  const stopping = f.controller.removeSource(old.shareId).then(() => { retired = true; });
  await tick();
  assert.equal(retired, false, 'Stop cannot claim retirement while the Main acknowledgement is pending.');
  gate.resolve(); await Promise.all([changing, syncing, stopping]);
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, 2);
  assert.equal(f.sources.size, 0);
});

test('proven source retirement with warnings releases renderer state and permits sharing again without a restart', async t => {
  const f = fixture(t, { commandResult: command => command.action === 'source-remove'
    ? { kind: 'retired-with-errors', remoteAcknowledged: true, error: 'Native owner retired with a stop warning' } : undefined });
  const source = await f.local();
  await f.controller.attachLocalPreview(source.shareId);
  assert.equal(f.elements.size, 1);
  await f.controller.removeSource(source.shareId);
  assert.equal(f.elements.size, 0);
  assert.equal(f.sources.size, 0);
  assert.ok(f.errors.some(row => row[1] === 'Native media retired with cleanup errors'));
  const replacement = await f.local();
  assert.notEqual(replacement.instanceId, source.instanceId);
  await f.controller.attachLocalPreview(replacement.shareId);
  f.emit({ type: 'state', publisherSessionId: 'self', shareId: source.shareId,
    sourceInstanceId: source.instanceId, state: 'closed' });
  await tick();
  assert.equal(f.elements.size, 1, 'Late old-source closure must not remove the replacement preview.');
  await f.controller.removeSource(replacement.shareId);
  assert.equal(f.elements.size, 0);
  await f.controller.close();
});

test('a proved Watch stop with warnings permits a fresh presentation in the same renderer call', async t => {
  const f = fixture(t, { commandResult: command => command.action === 'stop'
    ? { kind: 'retired-with-errors', remoteAcknowledged: true, error: 'Receiver retired with a stop warning' } : undefined });
  f.watching(true); await f.controller.sync();
  const previous = f.commands.findLast(command => command.action === 'watch');
  f.watching(false); await f.controller.sync();
  assert.equal(f.elements.size, 0);
  assert.equal(f.watches.size, 0);
  f.watching(true); await f.controller.sync();
  const replacement = f.commands.findLast(command => command.action === 'watch');
  assert.equal(replacement.callId, previous.callId);
  assert.notEqual(replacement.presentationId, previous.presentationId);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  assert.equal(f.watches.size, 1);
  await f.controller.close();
});

test('failed source removal retains its original cleanup obligation until the Main acknowledges retry', async t => {
  const f = fixture(t), source = await f.local();
  let failures = 1;
  f.hook(async command => {
    if (command.action === 'source-remove' && failures-- > 0) throw new Error('modeled Main cleanup failure');
  });
  await assert.rejects(f.controller.removeSource(source.shareId), /modeled Main cleanup failure/);
  await assert.rejects(f.controller.addSource(input), /still retiring/);
  await f.controller.removeSource(source.shareId);
  assert.equal(f.commands.filter(command => command.action === 'source-remove').length, 2);
  assert.equal(f.sources.size, 0);
});

test('native diagnostics use the captured source owner and discard observations from a retired source', async t => {
  const f = fixture(t), source = await f.local();
  f.otherVisibleContext();
  const idle = await f.controller.diagnostics('self', source.shareId);
  assert.equal(idle.backend, 'native');
  assert.equal(idle.viewers, 0);
  assert.deepEqual(idle.endpoints, []);
  assert.equal(await f.controller.diagnostics('another-publisher', source.shareId), null);
  const gate = deferred();
  f.hook(async command => { if (command.action === 'diagnostics') await gate.promise; });
  const pending = f.controller.diagnostics('self', source.shareId);
  await tick();
  await f.controller.removeSource(source.shareId);
  gate.resolve();
  assert.equal(await pending, null);
});

test('retired diagnostic ownership returns unavailable metrics instead of a stream error or zero-valued sample', async t => {
  const f = fixture(t), source = await f.local();
  f.retireDiagnostics();
  assert.equal(await f.controller.diagnostics('self', source.shareId), null);
  assert.equal(f.errors.length, 0);
  assert.equal(f.sources.size, 1, 'Telemetry cancellation must not retire the broadcast.');
});

test('active native settings reject incompatible codecs and profiles before changing a source', async t => {
  const f = fixture(t);
  assert.equal(f.controller.settingsIssue(profile(3840, 2160, 144), 'vp9'), null, 'Inactive/browser sharing keeps its existing settings range.');
  const source = await f.local();
  const before = f.commands.length;
  assert.equal(f.controller.settingsIssue(profile(), 'vp9'), 'codec');
  assert.equal(f.controller.settingsIssue(profile(), 'av1'), null);
  assert.equal(f.controller.settingsIssue(profile(), 'vp8'), 'codec');
  assert.equal(f.controller.settingsIssue(profile(), 'auto'), null);
  assert.equal(f.controller.settingsIssue(profile(), 'h264'), null);
  assert.equal(f.controller.settingsIssue(profile(3840, 2160, 120), 'h264'), null);
  assert.equal(f.controller.settingsIssue(profile(3840, 2160, 121), 'h264'), 'profile');
  assert.equal(f.controller.settingsIssue({ ...profile(3840, 2160, 60), screenBitrateKbps: 80000 }, 'h264'), null);
  assert.equal(f.controller.settingsIssue({ ...profile(), screenBitrateKbps: 80050 }, 'h264'), 'profile');
  assert.equal(f.controller.settingsIssue(profile(1920, 1080, 240), 'h264'), null);
  assert.equal(f.controller.settingsIssue(profile(1920, 1080, 241), 'h264'), 'profile');
  assert.equal(f.controller.settingsIssue({ ...profile(), screenBitrateKbps: 1501 }, 'h264'), 'profile');
  assert.equal(f.controller.settingsIssue({ ...profile(), audioBitrateKbps: 512 }, 'h264'), 'profile');
  assert.equal(f.commands.length, before, 'Validation cannot mutate a running source.');
  assert.equal(f.captures.get(source.shareId).source, source);
});

test('rapid resolution FPS and bitrate changes serialize exact instances without disturbing an active Watch', async t => {
  const f = fixture(t), old = await f.local(), gate = deferred();
  f.watching(true);
  await f.controller.sync();
  const watched = f.commands.filter(command => command.action === 'watch').length;
  let active = 0, peak = 0, admissions = 0;
  f.hook(async command => {
    if (command.action !== 'source-add') return;
    active++; peak = Math.max(peak, active);
    if (++admissions === 1) await gate.promise;
    await tick();
    active--;
  });
  const choices = [profile(), { ...profile(), screenFps: 120 },
    { ...profile(), screenFps: 120, screenBitrateKbps: 20000 }];
  const changes = choices.map(choice => f.controller.applyQuality(choice));
  await tick();
  assert.equal(f.captures.get(old.shareId).source, old);
  assert.equal(admissions, 1);
  gate.resolve();
  await Promise.all(changes);
  assert.equal(peak, 1);
  assert.equal(admissions, choices.length);
  const replacements = f.commands.filter(command => command.action === 'source-add').slice(1);
  assert.equal(replacements[0].replacesSourceInstanceId, old.instanceId);
  assert.equal(new Set(replacements.map(command => command.replacesSourceInstanceId)).size, choices.length);
  const current = f.captures.get(old.shareId).source;
  assert.deepEqual(current.video, { width: 1280, height: 720, fps: 120, maxBitrateKbps: 20000 });
  f.emit({ type: 'state', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId, state: 'closed' });
  await f.controller.sync();
  assert.equal(f.captures.get(old.shareId).source, current);
  assert.equal(f.commands.filter(command => command.action === 'watch').length, watched);
  assert.equal(f.commands.some(command => command.action === 'source-remove'), false);
});

test('failed quality admission preserves the original live instance and surfaces the error', async t => {
  const f = fixture(t), old = await f.local();
  f.hook(async command => {
    if (command.action === 'source-add' && command.video.width === 1280) throw new Error('modeled selected profile failure');
  });
  await assert.rejects(f.controller.applyQuality(profile()), /modeled selected profile failure/);
  const restored = f.captures.get(old.shareId).source;
  assert.equal(restored.instanceId, old.instanceId);
  assert.deepEqual(restored.video, old.video);
  assert.equal(f.sources.size, 1);
  assert.equal(f.announceCount(), 0);
  assert.equal(f.commands.some(command => command.action === 'source-remove'), false);
  assert.equal(f.events.filter(([type]) => type === 'local.screen_ended_externally').length, 0);
});

for (const captureKind of ['window', 'monitor', 'game']) {
  for (const preserveAspectRatio of [false, true]) {
    test(`${captureKind}: quality restoration preserves the exact ID, kind and aspect ratio ${preserveAspectRatio}`, async t => {
      const f = fixture(t);
      const selection = { ...input, captureKind, preserveAspectRatio,
        desktopSourceId: captureKind === 'monitor' ? `native-monitor:${'a'.repeat(64)}` : input.desktopSourceId };
      const old = await f.local(selection);
      f.hook(async command => {
        if (command.action === 'source-add' && command.video.width === 1280)
          throw new Error('modeled selected profile failure');
      });
      await assert.rejects(f.controller.applyQuality(profile()), /modeled selected profile failure/);
      const additions = f.commands.filter(command => command.action === 'source-add');
      assert.equal(additions.length, 2);
      assert.ok(additions.every(command => command.captureKind === captureKind && command.preserveAspectRatio === preserveAspectRatio
        && command.desktopSourceId === selection.desktopSourceId));
      const restored = f.captures.get(old.shareId);
      assert.equal(restored.captureKind, captureKind);
      assert.equal(restored.preserveAspectRatio, preserveAspectRatio);
      assert.equal(restored.desktopSourceId, selection.desktopSourceId);
      assert.equal(restored.source.instanceId, old.instanceId);
      assert.equal(f.events.some(([type]) => type === 'local.screen_ended_externally'), false);
    });
  }
}

test('a failure after acknowledged old retirement withdraws the old descriptor instead of resurrecting it', async t => {
  const f = fixture(t), old = await f.local();
  f.hook(async command => {
    if (command.action !== 'source-add') return;
    f.sources.clear();
    f.emit({ type: 'state', publisherSessionId: 'self', shareId: old.shareId, sourceInstanceId: old.instanceId, state: 'closed' });
    await tick();
    throw new Error('modeled failure after old retirement');
  });
  await assert.rejects(f.controller.applyQuality(profile()), /modeled failure after old retirement/);
  assert.equal(f.captures.has(old.shareId), false);
  assert.equal(f.sources.size, 0);
  assert.equal(f.announceCount(), 0);
  assert.equal(f.events.filter(([type, id]) => type === 'local.screen_ended_externally' && id === old.shareId).length, 1);
  const attempts = f.commands.filter(command => command.action === 'source-add').length;
  await f.controller.sync();
  assert.equal(f.commands.filter(command => command.action === 'source-add').length, attempts);
});

test('a failed join releases listeners and permits a fresh call', async t => {
  const f = fixture(t);
  f.hook(async command => { if (command.action === 'join') throw new Error('Admission rejected.'); });
  await assert.rejects(f.controller.addSource(input), /Admission rejected/);
  assert.equal(f.mainListeners.size + f.networkListeners.size, 0);
  f.hook(async () => {});
  await f.local();
  const joined = f.commands.filter(command => command.action === 'join');
  assert.equal(joined.length, 2);
  assert.notEqual(joined[0].callId, joined[1].callId);
});

test('closing during join waits for admission and retires it without admitting a source', async t => {
  const f = fixture(t), gate = deferred();
  f.hook(async command => { if (command.action === 'join') await gate.promise; });
  const rejected = assert.rejects(f.controller.addSource(input), { name: 'AbortError' });
  await tick();
  const closing = f.controller.close();
  await tick();
  assert.equal(f.commands.some(command => command.action === 'leave'), false);
  gate.resolve(); await Promise.all([rejected, closing]);
  assert.equal(f.commands.some(command => command.action === 'source-add'), false);
  assert.equal(f.mainListeners.size, 0);
});

test('Main requests are replied to outside source queues and use the captured call client', async t => {
  const f = fixture(t);
  f.hook(async command => {
    if (command.action === 'source-add') {
      f.otherVisibleContext();
      const reply = await f.request(command);
      assert.equal(reply.ok, true);
    }
  });
  await f.local();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].owner, 'call-client');
  assert.deepEqual(f.replies[0].value, { acknowledged: true });
});

test('a media release the server already performed when the call left voice is acknowledged, other refusals are not', async t => {
  // 42.13.11-beta: switching to a voice room on another server sent VOICE_LEAVE first; the server released the
  // share's SFU media and refused its late SFU_CLOSE_WEBRTC_TRANSPORT as "not yours" (PERMISSION_DENIED).
  const f = fixture(t);
  const denied = () => Object.assign(new Error('protocolError.permissionDenied'), { code: shared.ProtocolErrorCode.PERMISSION_DENIED });
  f.context.client.relayRequest = async () => { throw denied(); };
  const replies = [];
  f.hook(async command => {
    if (command.action !== 'source-add') return;
    const transport = { channelId: 'room', transportId: 'transport-1', purpose: 'screen' };
    replies.push(await f.request(command, 'rpc', { method: shared.MessageType.SFU_CLOSE_WEBRTC_TRANSPORT, payload: transport }));
    replies.push(await f.request(command, 'rpc', { method: shared.MessageType.SFU_PRODUCER_CLOSED,
      payload: { channelId: 'room', producerId: 'producer-1' } }));
    replies.push(await f.request(command, 'rpc', { method: shared.MessageType.SFU_PRODUCER_SET_PAUSED,
      payload: { channelId: 'room', producerId: 'producer-1', paused: true, purpose: 'screen' } }));
    replies.push(await f.request(command));
  });
  await f.local();
  assert.deepEqual(replies.map(reply => reply.ok), [true, true, false, false]);
  assert.deepEqual(replies[0].value, { channelId: 'room', transportId: 'transport-1', purpose: 'screen' });
  assert.deepEqual(replies[1].value, { channelId: 'room', producerId: 'producer-1' });
  assert.equal(replies[2].error, 'protocolError.permissionDenied');
});

test('presentation-stop acknowledgements carry explicit null rather than undefined JSON', async t => {
  const f = fixture(t);
  f.hook(async command => {
    if (command.action === 'source-add') {
      const reply = await f.request(command, 'presentation-stop');
      assert.equal(reply.ok, true);
      assert.equal(reply.value, null);
    }
  });
  await f.local();
});

test('screen signals reach Main in order, without waiting for or being lost with a roster update', async t => {
  const f = fixture(t), roster = deferred();
  await f.local();
  let failRoster = false;
  f.hook(async command => {
    if (command.action !== 'participants') return;
    if (failRoster) throw new Error('Roster retirement failed.');
    await roster.promise;
  });
  const watch = () => ({
    action: 'watch', fromSessionId: 'publisher', targetSessionId: 'self', publisherSessionId: 'self', channelId: 'room',
    shareId: input.shareId, sourceInstanceId: randomUUID(), subscriptionId: randomUUID(), quality: 'source', backend: 'native',
  });
  const deliver = signal => {
    for (const listener of f.networkListeners) listener(`message.${shared.MessageType.NATIVE_SCREEN_SIGNAL}`, signal);
  };
  const forwarded = () => f.commands.filter(command => command.action === 'signal').map(command => command.signal.subscriptionId);
  // The viewer joined the call: its roster entry must precede its Watch, whose retirements may take seconds.
  f.replaceRemote({ ...f.remote });
  const signals = [watch(), watch()];
  try {
    for (const signal of signals) deliver(signal);
    await tick();
    assert.deepEqual(forwarded(), signals.map(signal => signal.subscriptionId));
    const actions = f.commands.map(command => command.action);
    assert.ok(actions.lastIndexOf('participants') < actions.indexOf('signal'), 'Main receives the roster first.');
  } finally { roster.resolve(); }
  failRoster = true;
  f.replaceRemote({ ...f.remote, instanceId: randomUUID() });
  const late = watch();
  deliver(late);
  await tick();
  assert.deepEqual(forwarded(), [...signals, late].map(signal => signal.subscriptionId));
  assert.equal(f.errors.filter(entry => entry[2]?.error === 'Roster retirement failed.').length, 1,
    'The roster failure is still reported, once.');
});

test('Watch uses the owned DOM stream and current mute, deafen and per-user volume', async t => {
  const f = fixture(t);
  f.watching(true);
  f.audio({ muted: true, volume: 175 });
  await f.controller.sync();
  const command = f.commands.find(value => value.action === 'watch');
  assert.deepEqual(command.audio, { sinkId: 'default', muted: true, volume: 1.75 });
  assert.equal(f.context.participants.get('publisher').remoteScreenStreams.size, 1);
  f.audio({ muted: false, deafened: true, volume: 40 });
  await f.controller.updateAudio();
  assert.deepEqual(f.commands.at(-1), { action: 'watch-audio', callId: command.callId, presentationId: command.presentationId,
    publisherSessionId: 'publisher', shareId: f.remote.shareId, muted: true, volume: 0.4 });
  f.audio({ deafened: false, volume: 150, outputVolume: 50 });
  await f.controller.updateAudio();
  assert.equal(f.commands.at(-1).volume, 0.75, 'The master output level scales the per-user volume.');
  f.audio({ volume: 200, outputVolume: 200 });
  await f.controller.updateAudio();
  assert.equal(f.commands.at(-1).volume, 2, 'The combined level never exceeds the native maximum.');
  f.watching(false); await f.controller.sync();
  assert.equal(f.watches.size, 0);
  assert.equal(f.elements.size, 0);
  assert.equal(f.retired.length, 1);
  assert.equal(f.context.participants.get('publisher').remoteScreenStreams.size, 0);
});

test('Stop cancels a pending Watch immediately instead of waiting behind its readiness', async t => {
  const f = fixture(t), gate = deferred();
  f.watching(true);
  f.hook(async command => {
    if (command.action === 'watch') await gate.promise;
    if (command.action === 'stop') gate.resolve();
  });
  const rejected = assert.rejects(f.controller.sync(), { name: 'AbortError' });
  await tick();
  assert.equal(f.commands.some(command => command.action === 'watch'), true);
  f.watching(false);
  await Promise.all([rejected, f.controller.sync()]);
  assert.equal(f.watches.size, 0);
  assert.equal(f.elements.size, 0);
});

test('Stop during attachment waits for its owner and never starts a late subscription', async t => {
  const f = fixture(t), gate = deferred();
  f.attachHook(async () => gate.promise);
  f.watching(true);
  const rejected = assert.rejects(f.controller.sync(), { name: 'AbortError' });
  await tick(); f.watching(false);
  const stopped = f.controller.sync();
  await tick();
  assert.equal(f.elements.size, 1, 'Attachment still owns its element.');
  gate.resolve(); await Promise.all([rejected, stopped]);
  assert.equal(f.commands.some(command => command.action === 'watch'), false);
  assert.equal(f.elements.size, 0);
});

test('quality changes replace the receiver, but output-device changes retain it and current audio preferences', async t => {
  const f = fixture(t);
  f.watching(true); await f.controller.sync();
  f.quality('480p30'); await f.controller.sync();
  f.audio({ muted: true, volume: 80 });
  await f.controller.setOutputDeviceId('another-output');
  const watches = f.commands.filter(command => command.action === 'watch');
  assert.deepEqual(watches.map(command => command.quality), ['source', '480p30']);
  assert.equal(new Set(watches.map(command => command.presentationId)).size, 2);
  const changed = f.commands.findLast(command => command.action === 'watch-audio');
  assert.equal(changed.presentationId, watches[1].presentationId);
  assert.equal(changed.sinkId, 'another-output');
  assert.equal(changed.muted, true);
  assert.equal(changed.volume, 0.8);
  assert.equal(f.retired.length, 1);
});

test('mute, deafen, volume and output selection preserve one Watch, video owner and playing state', async t => {
  const f = fixture(t);
  f.watching(true); await f.controller.sync();
  const owner = [...f.elements.values()][0];
  for (const device of ['headphones', 'speakers', 'default']) {
    f.audio({ muted: true, deafened: false, volume: 3 });
    await f.controller.updateAudio();
    f.audio({ muted: false, deafened: true });
    await f.controller.setOutputDeviceId(device);
    f.audio({ deafened: false, volume: 100 });
    await f.controller.sync();
    assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
    assert.equal([...f.elements.values()][0], owner);
  }
  assert.equal(f.commands.filter(command => command.action === 'watch').length, 1);
  assert.equal(f.stopped.length + f.retired.length, 0);
});

test('a dragged volume slider leaves at most one change waiting per screen, which applies the final values', async t => {
  const f = fixture(t), held = deferred();
  f.watching(true); await f.controller.sync();
  let first = true;
  f.hook(async command => {
    if (command.action !== 'watch-audio' || !first) return;
    first = false;
    await held.promise;
  });
  const updates = [];
  try {
    for (let volume = 1; volume <= 50; volume++) {
      f.audio({ volume });
      updates.push(f.controller.updateAudio());
      await tick();
    }
  } finally { held.resolve(); }
  await Promise.all(updates);
  const sent = f.commands.filter(command => command.action === 'watch-audio');
  assert.deepEqual(sent.map(command => command.volume), [0.01, 0.5]);
});

test('unchanged audio preferences reach no native receiver, whatever triggers the update', async t => {
  const f = fixture(t);
  f.watching(true); await f.controller.sync();
  for (let index = 0; index < 5; index++) {
    await f.controller.updateAudio();
    await f.controller.sync();
  }
  assert.equal(f.commands.filter(command => command.action === 'watch-audio').length, 0);
  f.audio({ muted: true });
  await f.controller.updateAudio();
  await f.controller.sync();
  assert.equal(f.commands.filter(command => command.action === 'watch-audio').length, 1);
  await f.controller.setOutputDeviceId('headphones');
  assert.deepEqual(f.commands.filter(command => command.action === 'watch-audio').at(-1),
    { action: 'watch-audio', callId: f.commands.find(command => command.action === 'watch').callId,
      publisherSessionId: 'publisher', shareId: f.remote.shareId,
      presentationId: f.commands.find(command => command.action === 'watch').presentationId,
      muted: true, volume: 1, sinkId: 'headphones' });
  await f.controller.updateAudio();
  assert.equal(f.commands.filter(command => command.action === 'watch-audio').length, 2);
});

test('a voice update overlapping a rejected output change keeps the screen playing and its audio controllable', async t => {
  const f = fixture(t), held = deferred();
  f.watching(true); await f.controller.sync();
  let first = true;
  f.hook(async command => {
    if (command.action !== 'watch-audio') return;
    if (first) { first = false; await held.promise; }
    if (command.sinkId === 'speakers') throw new Error('Output unavailable');
  });
  f.audio({ volume: 50 });
  const sliding = f.controller.updateAudio();
  await tick();
  const changing = assert.rejects(f.controller.setOutputDeviceId('speakers'), AggregateError);
  await tick();
  const syncing = f.controller.sync();
  await tick();
  held.resolve();
  await Promise.all([sliding, changing, syncing]);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  f.audio({ deafened: true });
  await f.controller.updateAudio();
  assert.equal(f.commands.filter(command => command.action === 'watch-audio').at(-1).muted, true);
  assert.equal(f.commands.filter(command => command.action === 'watch').length, 1);
  assert.equal(f.stopped.length + f.retired.length, 0);
});

test('a chosen screen output that is not connected plays on the system default instead of failing the Watch', async t => {
  const f = fixture(t);
  await f.controller.setOutputDeviceId('usb-headset');
  f.outputs(['speakers']);
  f.watching(true); await f.controller.sync();
  const first = f.commands.find(command => command.action === 'watch');
  assert.equal(first.audio.sinkId, '');
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  assert.deepEqual(f.toasts, ['screenShare.audioOutputFallback']);
  // Another Watch during the same absence is not announced again.
  f.replaceRemote({ ...f.remote, instanceId: randomUUID() });
  f.watching(true); await f.controller.sync();
  const second = f.commands.findLast(command => command.action === 'watch');
  assert.notEqual(second.presentationId, first.presentationId);
  assert.equal(second.audio.sinkId, '');
  assert.equal(f.toasts.length, 1);
});

test('screen audio leaves an unplugged output for the default and returns when it is connected again', async t => {
  const f = fixture(t);
  await f.controller.setOutputDeviceId('usb-headset');
  f.outputs(['usb-headset', 'speakers']);
  f.watching(true); await f.controller.sync();
  assert.equal(f.commands.find(command => command.action === 'watch').audio.sinkId, 'usb-headset');
  const owner = [...f.elements.values()][0];
  const outputs = () => f.commands.filter(command => command.action === 'watch-audio').map(command => command.sinkId);
  f.outputs(['speakers']); f.devicesChanged(); await settle();
  assert.deepEqual(outputs(), ['']);
  assert.deepEqual(f.toasts, ['screenShare.audioOutputFallback']);
  f.devicesChanged(); await settle();
  assert.deepEqual(outputs(), [''], 'An unrelated device change moves nothing.');
  f.outputs(['usb-headset', 'speakers']); f.devicesChanged(); await settle();
  assert.deepEqual(outputs(), ['', 'usb-headset']);
  f.outputs(['speakers']); f.devicesChanged(); await settle();
  assert.deepEqual(outputs(), ['', 'usb-headset', '']);
  assert.equal(f.toasts.length, 2, 'Each new absence is announced.');
  assert.equal(f.commands.filter(command => command.action === 'watch').length, 1);
  assert.equal([...f.elements.values()][0], owner);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  assert.equal(f.stopped.length + f.retired.length, 0);
});

test('output devices that cannot be listed keep the chosen output, and the default output never falls back', async t => {
  const f = fixture(t);
  await f.controller.setOutputDeviceId('usb-headset');
  f.watching(true); await f.controller.sync();
  assert.equal(f.commands.find(command => command.action === 'watch').audio.sinkId, 'usb-headset');
  await f.controller.setOutputDeviceId('');
  f.outputs(['speakers']); f.devicesChanged(); await settle();
  assert.deepEqual(f.commands.filter(command => command.action === 'watch-audio').map(command => command.sinkId), ['']);
  assert.deepEqual(f.toasts, []);
});

test('rejected output selection preserves video and allows selecting another device without rewatching', async t => {
  const f = fixture(t);
  f.watching(true); await f.controller.sync();
  f.hook(async command => {
    if (command.action === 'watch-audio' && command.sinkId === 'missing-output') throw new Error('Output unavailable');
  });
  await assert.rejects(f.controller.setOutputDeviceId('missing-output'), AggregateError);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  await f.controller.setOutputDeviceId('working-output');
  await f.controller.sync();
  assert.equal(f.commands.filter(command => command.action === 'watch').length, 1);
  assert.equal(f.commands.findLast(command => command.sinkId).sinkId, 'working-output');
  assert.equal(f.retired.length, 0);
});

test('output selection during presentation attachment keeps the pending video and uses the latest output', async t => {
  const f = fixture(t), gate = deferred();
  f.attachHook(() => gate.promise);
  f.watching(true);
  const watching = f.controller.sync();
  await tick();
  await f.controller.setOutputDeviceId('new-output');
  gate.resolve(); await watching;
  const watches = f.commands.filter(command => command.action === 'watch');
  assert.equal(watches.length, 1);
  assert.equal(watches[0].audio.sinkId, 'new-output');
  assert.equal(f.retired.length, 0);
});

test('a device rejection overlapping the Watch acknowledgement cannot fail or retire the video', async t => {
  const f = fixture(t), watchingGate = deferred(), outputGate = deferred();
  f.hook(async command => {
    if (command.action === 'watch') await watchingGate.promise;
    if (command.action === 'watch-audio' && command.sinkId === 'missing-output') await outputGate.promise;
  });
  f.watching(true);
  const watching = f.controller.sync();
  await tick();
  const changing = assert.rejects(f.controller.setOutputDeviceId('missing-output'), AggregateError);
  await tick();
  watchingGate.resolve();
  await tick();
  outputGate.reject(new Error('Output unavailable'));
  await Promise.all([watching, changing]);
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
  assert.equal(f.commands.filter(command => command.action === 'watch').length, 1);
  assert.equal(f.commands.filter(command => command.sinkId === 'missing-output').length, 1);
  assert.equal(f.stopped.length + f.retired.length, 0);
});

test('same-call source replacements renew watched presentations and preserve output, mute and volume', async t => {
  const f = fixture(t);
  f.audio({ muted: true, volume: 65 });
  await f.controller.setOutputDeviceId('screen-headphones');
  f.watching(true);
  await f.controller.sync();
  for (const shareId of ['remote-screen', 'monitor-screen', 'monitor-screen', 'game-screen']) {
    const old = f.remote;
    const oldWatch = f.commands.findLast(command => command.action === 'watch');
    const stoppedBefore = f.stopped.length;
    f.replaceRemote({ ...old, shareId, instanceId: randomUUID() });
    // New share IDs require explicit Watch consent; same-ID publisher restarts
    // retain that intent. Neither operation may retain the old presentation.
    f.watching(true);
    await f.controller.sync();
    const nextWatch = f.commands.findLast(command => command.action === 'watch');
    assert.equal(nextWatch.callId, oldWatch.callId);
    assert.notEqual(nextWatch.presentationId, oldWatch.presentationId);
    assert.deepEqual(nextWatch.audio, { sinkId: 'screen-headphones', muted: true, volume: 0.65 });
    assert.ok(f.stopped.length > stoppedBefore);
    assert.equal(f.watches.size, 1);
    assert.equal(f.elements.size, 1);
    f.emit({ type: 'state', publisherSessionId: 'publisher', shareId: old.shareId,
      sourceInstanceId: old.instanceId, presentationId: oldWatch.presentationId, state: 'closed' });
    f.emit({ type: 'error', publisherSessionId: 'publisher', shareId: old.shareId,
      sourceInstanceId: old.instanceId, presentationId: oldWatch.presentationId, reason: 'capture-failed',
      message: 'Late retired capture error' });
    await tick();
    assert.equal(f.controller.getWatchState('publisher', shareId).state, 'playing');
  }
});

test('failed quality retirement displays an error and Retry completes cleanup before restarting', async t => {
  const f = fixture(t);
  f.watching(true); await f.controller.sync();
  f.hook(async command => { if (command.action === 'stop') throw new Error('Retirement was not acknowledged.'); });
  f.quality('480p30');
  await assert.rejects(f.controller.sync(), /retirement failed/);
  assert.deepEqual(f.controller.getWatchState('publisher', f.remote.shareId), {
    state: 'unavailable', reason: 'connection-failed', receiver: 'native',
  });
  f.hook(async () => {});
  await f.controller.retry('publisher', f.remote.shareId);
  assert.equal(f.commands.filter(command => command.action === 'watch').at(-1).quality, '480p30');
  assert.equal(f.controller.getWatchState('publisher', f.remote.shareId).state, 'playing');
});

test('network loss retires local owners without forwarding to the replacement connection', async t => {
  const f = fixture(t);
  await f.local();
  f.disconnected();
  await f.controller.close();
  assert.equal(f.commands.at(-1).action, 'leave-local');
  assert.equal(f.requests.length, 0);
  assert.equal(f.mainListeners.size, 0);
});
