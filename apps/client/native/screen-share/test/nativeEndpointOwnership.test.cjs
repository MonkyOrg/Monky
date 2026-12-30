'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { CaptureBridge } = require('../runtime/captureBridge.cjs');
const { NativeScreenEndpoint, assertNativeScreenEndpointLocallyClosed } = require('../runtime/nativeEndpoint.cjs');
const { NativeRtcCommands } = require('../runtime/nativeRtcCommands.cjs');
const { decoderFailureObservations } = require('../runtime/nativeVideoDiagnostics.cjs');

function fixture({ incomplete = false, role = 'receive', mode = 'p2p', audio = false,
  target = { hwnd: 12345, expectedProcessId: 56789 }, captureEncoder = 'auto', captureModule, preserveAspectRatio,
  video = { width: 1920, height: 1080, fps: 120, maxBitrateKbps: 20000 }, quality = 'source',
  captureRuntime = {}, captureDirectory = path.resolve(__dirname, 'modeled-capture'), timers, send = async () => {}, h264Profile,
  codec, gpuPriority } = {}) {
  let finish, closeCalls = 0, engineOptions;
  const contract = require('../runtime/nativeRtc/engine/contract.json');
  const capabilities = { abiVersion: contract.abiVersion, contractRevision: contract.contractRevision,
    audioExtensionVersion: contract.audioExtensionVersion, audioAvailable: true, ...contract.requiredCompiledCapabilities };
  const errors = [], contexts = [], requests = [], states = [], diagnostics = [];
  const closing = new Promise(resolve => { finish = resolve; });
  const engine = {
    ready: Promise.resolve(),
    request: async (_id, operation) => {
      requests.push(operation);
      if (role === 'publish' && operation === 'source.createEncodedVideo') return { sourceId: 1 };
      assert.fail(`An unwatched endpoint cannot allocate transport resources: ${operation}`);
    },
    submitEncodedFrame() { assert.fail('A local-only preview cannot submit network media.'); },
    cancel() {}, releaseFrame() {},
    respond() { assert.fail('An unwatched endpoint cannot acknowledge transport creation.'); },
    close() { closeCalls++; return closing; },
  };
  for (const method of ['grantAudioCredits', 'audioClockProbe', 'calibrateAudioClock', 'setAudioOutputFeedback'])
    engine[method] = () => assert.fail(`An unwatched preview cannot open audio output: ${method}`);
  if (incomplete) delete engine.releaseFrame;
  const frame = { isDestroyed: () => false, postMessage() {}, url: 'file:///C:/modeled/index.html' };
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: frame });
  const endpoint = new NativeScreenEndpoint({
    runtime: { ...captureRuntime, rtc: { createEngine: options => { engineOptions = options; return engine; },
      capabilities: () => capabilities } },
    textures: { importSharedTexture() {}, sendSharedTexture() {} },
    role, mode, sessionId: role === 'publish' ? 'publisher' : 'viewer', publisherSessionId: 'publisher', channelId: 'channel',
    pipelineId: randomUUID(), source: { shareId: 'screen', instanceId: randomUUID(), audio,
      video, ...(codec ? { codec } : {}) },
    quality, destination: { frame, presentationId: randomUUID() },
    target, captureEncoder, preserveAspectRatio, captureDirectory, ...(h264Profile ? { h264Profile } : {}),
    ...(gpuPriority ? { gpuPriority } : {}),
    ...(audio ? { audio: { sinkId: '', muted: true, volume: 0, maxBitrateBps: 128000,
      captureModule: captureModule ?? { createPacketCapture() { assert.fail('Preview-only demand cannot capture PCM.'); } },
      output: { webContents, frame, expectedUrl: frame.url,
        createMessageChannel() { assert.fail('An unwatched preview cannot create an audio-output port.'); } },
    } } : {}),
    rpc: async () => assert.fail('An unwatched preview cannot allocate SFU resources.'),
    send, onError: (error, context) => { errors.push(error); contexts.push(context); },
    onState: state => states.push(state), onDiagnostic: error => diagnostics.push(error),
    ...(timers ? { timers } : {}),
  });
  return { endpoint, engine, engineOptions, errors, contexts, requests, states, diagnostics, finish, closeCalls: () => closeCalls };
}

test('publisher fixes its H264 ceiling before engine startup and source creation, receiver keeps Main6', async () => {
  for (const mode of ['p2p', 'sfu']) {
    for (const [width, height, fps, level] of [[1920, 1080, 120, 51], [1920, 1080, 240, 52], [3840, 2160, 60, 52], [3840, 2160, 120, 60]]) {
      for (const role of ['publish', 'receive']) {
        const f = fixture({ mode, role, video: { width, height, fps, maxBitrateKbps: 80000 } });
        try {
          assert.deepEqual(f.requests, [], 'The codec ceiling must exist before any source can be allocated.');
          assert.equal(f.engineOptions.maximumH264Level, role === 'publish' ? level : 60);
          assert.equal(f.engineOptions.videoInput, role === 'publish' ? 'encoded-h264' : 'nv12');
          await f.endpoint.ready;
        } finally {
          f.finish({ closed: true });
          await f.endpoint.close();
        }
      }
    }
  }
});

test('the compatible format starts a Constrained Baseline engine, and only for H.264 (#858)', async () => {
  for (const mode of ['p2p', 'sfu']) {
    const f = fixture({ mode, role: 'publish', h264Profile: 'constrained-baseline', captureEncoder: 'obs_x264' });
    try {
      assert.equal(f.engineOptions.videoInput, 'encoded-h264-cb');
      assert.equal(f.endpoint.h264Profile, 'constrained-baseline');
      await f.endpoint.ready;
    } finally {
      f.finish({ closed: true });
      await f.endpoint.close();
    }
    const main = fixture({ mode, role: 'publish', h264Profile: 'main' });
    try { assert.equal(main.engineOptions.videoInput, 'encoded-h264'); }
    finally { main.finish({ closed: true }); await main.endpoint.close(); }
  }
  assert.throws(() => fixture({ role: 'publish', h264Profile: 'high' }), /Unknown H.264/);
  assert.throws(() => fixture({ role: 'publish', h264Profile: 'constrained-baseline', codec: 'av1',
    captureEncoder: 'monky_aom_av1' }), /no H.264 profile/);
});

test('a lower-quality rendition of a Main6 source starts its own Main5.1 factory', async () => {
  for (const mode of ['p2p', 'sfu']) {
    for (const quality of ['1080p60', '720p60', '480p30']) {
      const f = fixture({ role: 'publish', mode, quality,
        video: { width: 3840, height: 2160, fps: 120, maxBitrateKbps: 80000 } });
      try {
        assert.equal(f.engineOptions.maximumH264Level, 51);
        assert.ok(f.endpoint.profile.width <= 1920 && f.endpoint.profile.fps <= 60);
        await f.endpoint.ready;
      } finally {
        f.finish({ closed: true });
        await f.endpoint.close();
      }
    }
  }
});

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: minimizing without capture packets gates native recovery and resumes only after the actual ACK`, async t => {
    const f = fixture({ role: 'publish', mode });
    t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
    await f.endpoint.ready;
    let paused = false, acknowledge, recovering = true;
    const gates = [], submitted = [], idrs = [];
    f.endpoint.isSourcePaused = () => paused;
    f.endpoint.sourceAttached = true;
    f.endpoint.sourceEnabled = true;
    f.endpoint.flow.setDemand(true);
    f.endpoint.flow.setConnected(true);
    f.endpoint.flow.bind({
      async setBitrate() { assert.fail('Visibility must not change bitrate.'); },
      async requestKeyFrame() { idrs.push(true); return { mode: 'next-real-idr', keyframeConfirmed: false }; },
    });
    f.engine.request = async (_id, operation, target, data) => {
      assert.equal(operation, 'source.setEnabled');
      assert.equal(target, 1);
      gates.push(data.enabled);
      await new Promise(resolve => { acknowledge = resolve; });
      recovering = false;
      return { enabled: data.enabled };
    };
    f.engine.submitEncodedFrame = (sourceId, frame) => {
      assert.equal(recovering, false, 'An expired recovery must not survive a real visibility pause.');
      submitted.push(frame);
      return { copied: true, sourceId, frameId: frame.frameId, networkDeliveryConfirmed: false };
    };
    const frame = id => ({ frameId: id, keyframe: true, data: Buffer.from([1]),
      timestampUs: id * 1000000, durationUs: 16667, ntpTimeMs: -1,
      pts: String(id), dts: String(id), timebaseNumerator: 1, timebaseDenominator: 60 });
    paused = true;
    const pause = f.endpoint.refreshSourceState();
    assert.equal(f.endpoint.refreshSourceState(), pause, 'One native gate owns concurrent visibility observations.');
    assert.deepEqual(gates, [false], 'Disabling cannot wait for another capture packet.');
    f.endpoint.flow.packet(frame(1));
    assert.equal(submitted.length, 0);
    acknowledge(); await pause;
    assert.equal(f.endpoint.flow.capturePaused, true);
    assert.deepEqual(idrs, []);
    paused = false;
    const resume = f.endpoint.refreshSourceState();
    f.endpoint.flow.packet(frame(2));
    assert.equal(submitted.length, 0, 'Restoration cannot submit before native reactivation.');
    acknowledge(); await resume;
    assert.deepEqual(gates, [false, true]);
    assert.equal(idrs.length, 1);
    assert.equal(f.endpoint.flow.capturePaused, false);
    const actual = frame(3);
    f.endpoint.flow.packet(actual);
    assert.equal(submitted[0].data, actual.data);
    assert.equal(submitted[0].timestampUs, actual.timestampUs);
    f.endpoint.flow.released({ target: 1, data: { sourceId: 1, frameId: 3,
      nativeCopyRetired: true, networkDeliveryConfirmed: false } });
    assert.equal(f.closeCalls(), 0);
    assert.deepEqual(f.errors, []);
  });
}

test('Stop during a visibility ACK never resumes native admission or requests a replacement keyframe', async t => {
  const f = fixture({ role: 'publish', mode: 'sfu' });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  f.endpoint.sourceAttached = true;
  let acknowledge;
  f.engine.request = async (_id, operation, _target, data) => {
    assert.equal(operation, 'source.setEnabled');
    await new Promise(resolve => { acknowledge = resolve; });
    return { enabled: data.enabled };
  };
  f.endpoint.flow.requestIdr = () => assert.fail('Stop cannot request new capture feedback.');
  const gate = f.endpoint.refreshSourceState();
  f.endpoint.stopRequested = true;
  acknowledge(); await gate;
  assert.equal(f.endpoint.flow.capturePaused, true);
  assert.equal(f.endpoint.demandWork.size, 0);
});

test('visibility changes during a native ACK apply the latest state before readmitting any frames', async t => {
  const f = fixture({ role: 'publish' });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  let paused = true, acknowledge;
  const gates = [];
  f.endpoint.sourceAttached = true;
  f.endpoint.sourceEnabled = true;
  f.endpoint.isSourcePaused = () => paused;
  f.engine.request = async (_id, operation, _target, data) => {
    assert.equal(operation, 'source.setEnabled');
    gates.push(data.enabled);
    await new Promise(resolve => { acknowledge = resolve; });
    return { enabled: data.enabled };
  };
  const work = f.endpoint.refreshSourceState();
  paused = false;
  assert.equal(f.endpoint.refreshSourceState(), work);
  acknowledge();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(gates, [false, true]);
  assert.equal(f.endpoint.flow.capturePaused, true);
  paused = true;
  f.endpoint.refreshSourceState();
  acknowledge();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(gates, [false, true, false]);
  acknowledge(); await work;
  assert.equal(f.endpoint.flow.capturePaused, true);
  assert.equal(f.endpoint.sourceEnabled, false);
  assert.deepEqual(f.errors, []);
});

test('failed native visibility acknowledgement stays paused and reports the original error', async t => {
  const f = fixture({ role: 'publish' });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  f.endpoint.sourceAttached = true;
  const failure = new Error('Native visibility control failed');
  f.engine.request = async () => { throw failure; };
  await assert.rejects(f.endpoint.refreshSourceState(), error => error === failure);
  assert.equal(f.endpoint.flow.capturePaused, true);
  assert.equal(f.endpoint.sourceEnabled, false);
  assert.equal(f.errors[0], failure);
});

test('P2P source admission enables native input even though its transport has no SFU producer receipt', async t => {
  const f = fixture({ role: 'publish' });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  const requests = [];
  f.endpoint.transport.addSource = async () => undefined;
  f.endpoint.refreshCapture = () => {};
  f.engine.request = async (_id, operation, _target, data) => {
    requests.push({ operation, ...data });
    return { enabled: data.enabled };
  };
  await f.endpoint.setDemand(1, false);
  assert.equal(f.endpoint.publication, undefined);
  assert.equal(f.endpoint.sourceAttached, true);
  assert.equal(f.endpoint.sourceEnabled, true);
  assert.deepEqual(requests, [{ operation: 'source.setEnabled', enabled: true }]);
  assert.deepEqual(f.errors, []);
});

test('SFU admission timeout retains its endpoint and retry waits for real closure', async t => {
  const f = fixture({ role: 'publish', mode: 'sfu' });
  await f.endpoint.ready;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  f.endpoint.demandWork.add(pending);
  const stopping = assert.rejects(f.endpoint.close(), /admission is still pending/);
  t.mock.timers.tick(15000);
  await stopping;
  assert.equal(f.closeCalls(), 0);
  assert.equal(f.endpoint.closed, false);
  assert.equal(f.endpoint.closing, false, 'The admitted callback still owns its original broker scope.');
  await assert.rejects(f.endpoint.setDemand(1, false), { name: 'AbortError' });
  finish();
  f.endpoint.demandWork.delete(pending);
  const retry = f.endpoint.close();
  f.finish({ closed: true });
  await retry;
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
});

test('a genuine admitted failure during SFU drain remains visible instead of becoming cancellation', async () => {
  const f = fixture({ role: 'publish', mode: 'sfu' });
  await f.endpoint.ready;
  let reject;
  const admitted = new Promise((_resolve, fail) => { reject = fail; });
  f.endpoint.transport.addSource = () => admitted;
  const failure = Object.assign(new Error('Modeled active native admission failed'), { code: 'ERR_RTC_ADMISSION' });
  const opening = assert.rejects(f.endpoint.setDemand(1, false), failure);
  await new Promise(resolve => setImmediate(resolve));
  const closing = f.endpoint.close();
  reject(failure);
  await opening;
  f.finish({ closed: true });
  await closing;
  assert.deepEqual(f.errors, [failure]);
  assert.equal(f.endpoint.snapshot().errors[0].code, failure.code);
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
});

test('missing capture retirement preserves the original stop failure and permits a proven retry', async () => {
  const f = fixture({ role: 'publish' });
  await f.endpoint.ready;
  const failure = Object.assign(new Error('Modeled capture pipe did not reach EOF'),
    { code: 'ERR_SCREEN_CAPTURE_PIPE' });
  let retired = false;
  f.endpoint.host = {
    stop: async () => { if (!retired) throw failure; },
    snapshot: () => ({ nativeClosed: retired }),
  };
  f.finish({ closed: true });
  await assert.rejects(f.endpoint.close(), error => {
    assert.ok(error instanceof AggregateError);
    assert.ok(error.errors.includes(failure), 'The stop cause must not be replaced by a proof assertion.');
    assert.ok(error.errors.some(value => value.code === 'ERR_SCREEN_CAPTURE_RETIREMENT'));
    return true;
  });
  assert.equal(f.endpoint.nativeClosed, false);
  assert.throws(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
  retired = true;
  await f.endpoint.close();
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
});

test('failure diagnostics use cached counters without issuing RTC work or exposing native payloads', async () => {
  const f = fixture();
  await f.endpoint.ready;
  const snapshot = {
    state: 'ready', pendingOperations: 0, activeReceiverRoutes: 1, decodedFrames: 0,
    failure: { message: 'PRIVATE_FAILURE' }, sfu: { sdp: 'PRIVATE_SDP' },
    mf: { decoders: [{
      sessionId: 1,
      worker: { status: 0, observedAtRtcUs: 120, pendingFrames: 16, recoveryRequested: true,
        retainedLeases: 0, credential: 'PRIVATE_WORKER' },
      core: { submitted: 0, adapter: { vendorId: 4098, deviceId: 123, description: 'PRIVATE_ADAPTER' } },
      diagnostics: { operations: {
        'core-create': { calls: 1, inProgress: 1, returned: 0, lastStartSteadyUs: 100,
          message: 'PRIVATE_OPERATION' },
        PRIVATE_OPERATION: { calls: 9 },
      } },
    }] },
  };
  f.engine.snapshot = () => snapshot;
  const rows = f.endpoint.failureDiagnostics();
  assert.equal(rows[0].snapshotScope, 'cached-control-observation');
  assert.equal(rows[0].decodedFrames, 0);
  assert.equal(rows[1].pendingFrames, 16);
  assert.equal(rows[1].recoveryRequested, true);
  assert.equal(rows[2].vendorId, 4098);
  assert.equal(rows[3].operation, 'core-create');
  assert.equal(rows[3].inProgress, 1);
  assert.equal(rows[3].lastCompletionSteadyUs, null);
  assert.deepEqual(f.requests, []);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_/);
  snapshot.state = 'PRIVATE_STATE';
  snapshot.mf.decoders[0].worker.status = 'PRIVATE_STATUS';
  snapshot.mf.decoders = Array(64).fill(snapshot.mf.decoders[0]);
  const bounded = decoderFailureObservations(snapshot);
  assert.equal(bounded[0].state, null);
  assert.equal(bounded[0].decoderCount, 64);
  assert.equal(bounded[0].truncated, true);
  assert.equal(bounded.filter(row => row.kind === 'decoder-worker').length, 4);
  assert.equal(bounded[1].status, null);
  assert.doesNotMatch(JSON.stringify(bounded), /PRIVATE_/);
  f.finish({ closed: true });
  await f.endpoint.close();
});

test('cached failure logs retain the blocked native operation before recent calls with a bounded allowlist', () => {
  const nativeNames = ['mft-process-input', 'mft-process-output', 'gpu-output-copy', 'gpu-device-check',
    'gpu-texture-create', 'gpu-copy-submit', 'gpu-fence-signal', 'gpu-context-flush',
    'gpu-fence-poll', 'gpu-fence-arm', 'mf-sample-return', 'mft-end-streaming',
    'mft-shutdown', 'mf-platform-shutdown'];
  const names = ['core-create', 'core-enqueue', 'core-pump', 'core-flush', 'core-stop', 'core-abort',
    'core-stats-copy', 'cache-publish', 'callback', ...nativeNames];
  const operations = Object.fromEntries(names.map((name, index) => [name, {
    calls: 1, inProgress: 0, returned: 1, lastStartSteadyUs: 100 + index, message: 'PRIVATE_DETAIL',
  }]));
  Object.assign(operations['mft-process-output'], { inProgress: 1, returned: 0, lastStartSteadyUs: 1 });
  operations.PRIVATE_OPERATION = { calls: 999, inProgress: 1 };
  const decoder = { sessionId: 1, core: { pendingGpuCopies: 6 }, diagnostics: { operations, observedAtSteadyUs: 1000 } };
  const rows = decoderFailureObservations({ state: 'ready', mf: { decoders: Array(64).fill(decoder) } });
  assert.equal(rows.length, 61);
  assert.equal(rows.filter(row => row.operation === 'mft-process-output' && row.inProgress === 1).length, 4);
  assert.equal(rows.filter(row => nativeNames.includes(row.operation)).length, 16);
  assert.ok(rows.filter(row => row.kind === 'decoder-core').every(row =>
    row.nativeOperationCount === 14 && row.nativeOperationsTruncated && row.pendingGpuCopies === 6
    && row.nativeObservedAtSteadyUs === 1000));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_/);
});

const captureFailure = (code = 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE') => Object.assign(new Error(code), { code });

async function captureFixture(t, { failures = [captureFailure()], packetBeforeFailure = false, retirementGate,
  retirementFails = false, expectCloseFailure = false, gpuPriority, target = targets[1] } = {}) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'monky-game-fallback-')));
  const hosts = [], bitrates = [];
  let allowRetirement = !retirementFails;
  const f = fixture({
    role: 'publish', target, captureEncoder: 'h264_texture_amf', preserveAspectRatio: true,
    captureDirectory: directory, gpuPriority,
    captureRuntime: {
      host: { kind: 'verified-native-screen-capture-host', executable: path.join(directory, 'modeled-host.exe'), sha256: 'a'.repeat(64) },
      obs: { kind: 'verified-stock-obs-runtime', version: '32.1.1', binaryDirectory: directory, stockDirectory: directory },
    },
  });
  t.mock.method(CaptureBridge.prototype, 'prepare', async function(target, signal) {
    signal.throwIfAborted();
    this.source = target;
    this.modeledDirectory = f.endpoint.runDirectory;
    this.modeledArguments = this.argumentsForSource(target, this.runId);
    if (hosts.length) {
      assert.equal(hosts.at(-1).nativeClosed, true);
      await assert.rejects(fs.stat(hosts.at(-1).modeledDirectory), { code: 'ENOENT' });
    }
    hosts.push(this);
  });
  t.mock.method(CaptureBridge.prototype, 'start', async function() {
    assert.equal(f.endpoint.flow.host, undefined, 'Neither startup attempt may receive live feedback before its first AU.');
    const failure = failures[hosts.length - 1];
    if (!failure || packetBeforeFailure) {
      this.liveFrames.packets++;
      this.onPacket({ frameId: 1, data: Buffer.from([1]), timestampUs: 1000, keyframe: true });
    }
    if (failure) throw this.fail(failure);
    this.ready = true;
  });
  t.mock.method(CaptureBridge.prototype, 'stop', async function() {
    if (retirementGate && this === hosts[0]) {
      retirementGate.enter();
      await retirementGate.promise;
    }
    if (!allowRetirement) throw captureFailure('ERR_SCREEN_CAPTURE_RETIREMENT');
    this.nativeClosed = true;
    this.closed = true;
    if (this.firstError) throw this.firstError;
  });
  t.mock.method(CaptureBridge.prototype, 'setBitrate', async function(bitrateKbps) {
    assert.equal(this.ready, true);
    bitrates.push({ host: this, bitrateKbps });
    return { bitrateKbps, settingsAccepted: true, hardwareApplicationConfirmed: false };
  });
  t.after(async () => {
    allowRetirement = true;
    retirementGate?.resolve();
    const closing = f.endpoint.close();
    f.finish({ closed: true });
    if (expectCloseFailure) await assert.rejects(closing, AggregateError);
    else await closing;
    assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
    await fs.rm(directory, { recursive: true });
  });
  await f.endpoint.ready;
  return { ...f, hosts, bitrates, allowRetirement: () => { allowRetirement = true; },
    start: async () => { await f.endpoint.setDemand(0, true); return f.endpoint.captureWork; } };
}

const targets = [
  { kind: 'window', hwnd: 12345, expectedProcessId: 56789, expectedProcessCreationTime100ns: '123456789' },
  { kind: 'game', hwnd: 12345, expectedProcessId: 56789, expectedProcessCreationTime100ns: '123456789' },
  { kind: 'monitor', deviceId: String.raw`\\?\DISPLAY#SELECTED#ONE`, deviceName: String.raw`\\.\DISPLAY2`,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 } },
];

test('capture fixtures canonicalize inherited temporary-directory aliases', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'monky-game-temp-alias-')));
  t.after(() => fs.rm(root, { recursive: true }));
  const actual = path.join(root, 'actual'), alias = path.join(root, 'alias');
  await fs.mkdir(actual);
  await fs.symlink(actual, alias, 'junction');
  await t.test('fallback and retirement use the owned physical directory', async child => {
    child.mock.method(os, 'tmpdir', () => alias);
    const f = await captureFixture(child);
    assert.equal(f.endpoint.captureDirectory, await fs.realpath(f.endpoint.captureDirectory));
    await f.start();
    assert.deepEqual(f.hosts.map(host => host.source.kind), ['game', 'window']);
    assert.equal(f.states.filter(state => state.type === 'capture-fallback').length, 1);
    assert.deepEqual(f.errors, []);
  });
});

test('rejected Game Capture retires before one same-window Normal retry without replacing the engine or profile', async t => {
  const f = await captureFixture(t);
  f.endpoint.flow.feedback({ target: 1, data: { sourceId: 1, sequence: 1, kind: 'rate', bitrateBps: 3000000,
    requestedFps: 0, paused: false, fpsApplied: null, keyframeConfirmed: false, bitrateCeilingBps: 80000000 } });
  await f.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.hosts.map(host => host.source), [targets[1], { ...targets[1], kind: 'window' }]);
  assert.ok(f.hosts.every(host => host.modeledArguments.includes('--scale-mode=fit')
    && host.modeledArguments.includes('--fps=120') && host.modeledArguments.includes('--width=1920')));
  assert.equal(f.hosts[0].nativeClosed, true);
  assert.notEqual(f.hosts[0].runId, f.hosts[1].runId);
  assert.equal(f.endpoint.flow.host, f.hosts[1]);
  assert.equal(f.bitrates.length, 1);
  assert.equal(f.bitrates[0].host, f.hosts[1]);
  assert.equal(f.bitrates[0].bitrateKbps, 2700);
  assert.deepEqual(f.requests, ['source.createEncodedVideo']);
  assert.equal(f.closeCalls(), 0);
  assert.equal(f.endpoint.snapshot().captureMode, 'normal');
  assert.equal(f.endpoint.snapshot().captureState, 'running');
  assert.deepEqual(f.states.filter(state => state.type === 'capture-mode').map(state => state.capture), [
    { mode: 'game', ready: false }, { mode: 'normal', ready: false }, { mode: 'normal', ready: true },
  ]);
  assert.equal(f.states.filter(state => state.type === 'capture-fallback').length, 1);
  assert.equal(f.diagnostics.length, 1);
  assert.deepEqual(f.errors, []);
});

test('the chosen GPU priority reaches the Windows host, and its diagnostics become pipeline states', async t => {
  const f = await captureFixture(t, { failures: [], gpuPriority: 'realtime' });
  await f.start();
  const host = f.hosts[0];
  assert.ok(host.modeledArguments.includes('--gpu-priority=realtime'));
  const gpu = { requested: 'realtime', result: 'applied', priorityClass: 'realtime', threadPriority: 7, hags: 'disabled' };
  host.onCaptureDiagnostic({ kind: 'gpu-scheduling', value: gpu });
  const health = { obsTotalFrames: 120, obsLaggedFrames: 9, encoderTotalFrames: 120, encoderSkippedFrames: 0,
    outputPackets: 118, outputBytes: 4096, keyframes: 2 };
  host.onCaptureDiagnostic({ kind: 'health', value: health });
  assert.deepEqual(f.states.find(state => state.type === 'capture-gpu'), { type: 'capture-gpu', gpu });
  const reported = f.states.find(state => state.type === 'capture-health');
  assert.deepEqual(reported.health, health);
  assert.deepEqual(reported.video, { fps: f.endpoint.profile.fps, maxBitrateKbps: f.endpoint.profile.maxBitrateKbps });
  assert.equal(reported.sender.settingsKbps, f.endpoint.flow.currentKbps);
  assert.equal(reported.sender.allocationKbps, null);
  for (const name of ['observed', 'admitted', 'awaitingIdr', 'nativeRecoveryRequests', 'sourcePausedPackets'])
    assert.ok(Number.isSafeInteger(reported.sender[name]), name);
  assert.throws(() => fixture({ role: 'publish', gpuPriority: 'maximum' }), /Unknown capture GPU priority/);
  assert.deepEqual(f.errors, []);
});

test('a rejected Game Capture is reported only after its host retired, when its last OBS lines have arrived', async t => {
  const f = await captureFixture(t);
  const retiredWhenReported = [];
  f.endpoint.onDiagnostic = error => {
    f.diagnostics.push(error);
    retiredWhenReported.push(f.hosts[0].nativeClosed === true);
  };
  await f.start();
  assert.equal(f.diagnostics.length, 1);
  assert.deepEqual(retiredWhenReported, [true]);
  assert.deepEqual(f.errors, []);
});

test('successful Game Capture stays Game and never emits a fallback', async t => {
  const f = await captureFixture(t, { failures: [] });
  await f.start();
  assert.equal(f.hosts.length, 1);
  assert.equal(f.endpoint.snapshot().captureMode, 'game');
  assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
  assert.deepEqual(f.errors, []);
});

test('Normal retry failure is terminal and cannot recurse or hide behind the Game diagnostic', async t => {
  const normalFailure = captureFailure('ERR_SCREEN_CAPTURE_SOURCE');
  const f = await captureFixture(t, { failures: [captureFailure(), normalFailure], expectCloseFailure: true });
  await assert.rejects(f.start(), normalFailure);
  assert.equal(f.hosts.length, 2);
  assert.deepEqual(f.errors, [normalFailure]);
  assert.equal(f.endpoint.snapshot().captureMode, null);
});

for (const code of ['ERR_SCREEN_CAPTURE_SOURCE_LOST', 'ERR_SCREEN_CAPTURE_ENCODER_INITIALIZATION']) {
  test(`${code}: source loss and encoder failures do not authorize another capture method`, async t => {
    const error = captureFailure(code);
    const f = await captureFixture(t, { failures: [error], expectCloseFailure: code !== 'ERR_SCREEN_CAPTURE_SOURCE_LOST' });
    await assert.rejects(f.start(), error);
    assert.equal(f.hosts.length, 1);
    assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
  });
}

test('a Game Capture that already emitted a frame cannot reset the encoded timeline by retrying in place', async t => {
  const error = captureFailure();
  const f = await captureFixture(t, { failures: [error], packetBeforeFailure: true, expectCloseFailure: true });
  await assert.rejects(f.start(), error);
  assert.equal(f.hosts.length, 1);
  assert.equal(f.endpoint.snapshot().captureMode, 'game');
  assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
});

test('unproved capture retirement prevents fallback even when the original Game failure is recoverable', async t => {
  const f = await captureFixture(t, { retirementFails: true });
  await assert.rejects(f.start(), { code: 'ERR_SCREEN_CAPTURE_RETIREMENT' });
  assert.equal(f.hosts.length, 1);
  assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
  f.allowRetirement();
});

test('Stop during failed-Game retirement cancels fallback without a late Normal process or toast', async t => {
  let resolve, enter;
  const gate = { promise: new Promise(yes => { resolve = yes; }), resolve: () => resolve(),
    entered: new Promise(yes => { enter = yes; }), enter: () => enter() };
  const f = await captureFixture(t, { retirementGate: gate });
  const starting = assert.rejects(f.start(), { name: 'AbortError' });
  await gate.entered;
  const closing = f.endpoint.close();
  gate.resolve();
  f.finish({ closed: true });
  await Promise.all([starting, closing]);
  assert.equal(f.hosts.length, 1);
  assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
  assert.deepEqual(f.errors, []);
});

// The host's own text when OBS loaded without the GPU's encoder; the same code with another text is permanent.
const unregisteredEncoder = () => Object.assign(new Error('The selected hardware codec is not registered for this GPU'),
  { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });

for (const target of targets) {
  test(`${target.kind}: an encoder OBS left out while loading is tried once more on the same source, silently`, async t => {
    const failure = unregisteredEncoder();
    const f = await captureFixture(t, { target, failures: [failure] });
    await f.start();
    assert.deepEqual(f.hosts.map(host => host.source), [target, target]);
    assert.notEqual(f.hosts[0].runId, f.hosts[1].runId);
    assert.equal(f.endpoint.snapshot().captureState, 'running');
    assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
    assert.deepEqual(f.diagnostics, [failure], 'The recovered failure stays in the log.');
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.requests, ['source.createEncodedVideo'], 'The engine and its viewers survive the retry.');
  });
}

test('an encoder missing twice in a row is reported once, without a third host', async t => {
  const failures = [unregisteredEncoder(), unregisteredEncoder()];
  const f = await captureFixture(t, { target: targets[0], failures, expectCloseFailure: true });
  await assert.rejects(f.start(), failures[1]);
  assert.equal(f.hosts.length, 2);
  assert.deepEqual(f.errors, [failures[1]]);
  assert.deepEqual(f.diagnostics, [failures[0]]);
});

test('an encoder the GPU really lacks, or one that already emitted video, is not retried', async t => {
  for (const [name, error, packetBeforeFailure] of [
    ['permanent', captureFailure('ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED'), false], ['live', unregisteredEncoder(), true],
  ]) await t.test(name, async child => {
    const f = await captureFixture(child, { target: targets[0], failures: [error], packetBeforeFailure, expectCloseFailure: true });
    await assert.rejects(f.start(), error);
    assert.equal(f.hosts.length, 1);
    assert.deepEqual(f.errors, [error]);
  });
});

test('Game Capture keeps its Normal fallback after the encoder retry', async t => {
  const f = await captureFixture(t, { failures: [unregisteredEncoder(), captureFailure()] });
  await f.start();
  assert.deepEqual(f.hosts.map(host => host.source.kind), ['game', 'game', 'window']);
  assert.equal(f.states.filter(state => state.type === 'capture-fallback').length, 1);
  assert.deepEqual(f.errors, []);
});

test('Stop while the host without an encoder retires starts no other host', async t => {
  let resolve, enter;
  const gate = { promise: new Promise(yes => { resolve = yes; }), resolve: () => resolve(),
    entered: new Promise(yes => { enter = yes; }), enter: () => enter() };
  const f = await captureFixture(t, { target: targets[0], failures: [unregisteredEncoder()], retirementGate: gate });
  const starting = assert.rejects(f.start(), { name: 'AbortError' });
  await gate.entered;
  const closing = f.endpoint.close();
  gate.resolve();
  f.finish({ closed: true });
  await Promise.all([starting, closing]);
  assert.equal(f.hosts.length, 1);
  assert.deepEqual(f.errors, []);
});

test('fallback revalidates the exact selected window after retirement before starting Normal', async t => {
  const f = await captureFixture(t);
  f.endpoint.assertSourceCurrent = () => {
    if (f.hosts[0]?.nativeClosed) throw captureFailure('ERR_SCREEN_CAPTURE_SOURCE_LOST');
  };
  await assert.rejects(f.start(), { code: 'ERR_SCREEN_CAPTURE_SOURCE_LOST' });
  assert.equal(f.hosts.length, 1);
  assert.equal(f.states.some(state => state.type === 'capture-fallback'), false);
});

for (const selected of targets) for (const preserveAspectRatio of [undefined, false, true]) {
  test(`${selected.kind}/${preserveAspectRatio}: endpoint retains immutable exact target/encoder and preview never starts requested audio`, async t => {
    const target = structuredClone(selected);
    const f = fixture({ role: 'publish', target, captureEncoder: 'obs_nvenc_h264_tex', audio: true, preserveAspectRatio });
    t.after(async () => {
      const closing = f.endpoint.close(); f.finish({ closed: true }); await closing;
      assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
    });
    t.mock.method(f.endpoint, 'startCapture', async () => {});
    await f.endpoint.ready;
    if (target.kind === 'monitor') target.bounds.x = 1;
    else target.expectedProcessCreationTime100ns = '999';
    assert.deepEqual(f.endpoint.target, selected);
    assert.equal(Object.isFrozen(f.endpoint.target), true);
    if (selected.kind === 'monitor') assert.equal(Object.isFrozen(f.endpoint.target.bounds), true);
    assert.equal(f.endpoint.captureEncoder, 'obs_nvenc_h264_tex');
    assert.equal(f.endpoint.preserveAspectRatio, preserveAspectRatio ?? true);
    await f.endpoint.setDemand(0, true);
    assert.equal(f.endpoint.pcm, undefined);
    assert.equal(f.endpoint.audioStartWork, undefined);
    assert.equal(f.endpoint.audioOutput.owner.getStats().starts, 0);
    assert.deepEqual(f.requests, ['source.createEncodedVideo']);
    assert.deepEqual(f.errors, []);
  });
}

test('endpoint rejects malformed explicit targets and unknown encoders before native engine allocation', () => {
  for (const target of [
    { kind: 'game', hwnd: 12345, expectedProcessId: 56789 },
    { ...targets[0], expectedProcessCreationTime100ns: '0' },
    { ...targets[2], bounds: { ...targets[2].bounds, width: 0 } },
  ]) assert.throws(() => fixture({ role: 'publish', target }));
  assert.throws(() => fixture({ role: 'publish', target: targets[0], captureEncoder: 'vendor-nvidia' }));
  for (const preserveAspectRatio of [null, 0, 'true', {}])
    assert.throws(() => fixture({ role: 'publish', preserveAspectRatio }));
});

for (const selected of targets) {
  test(`${selected.kind}: endpoint PCM selection uses selected process or system mix excluding Monky`, async () => {
    let closeCapture, closeSource = false;
    const closed = new Promise(resolve => { closeCapture = resolve; });
    const selections = [], publications = [], errors = [];
    const format = { encoding: 'float32-interleaved', sampleRate: 48000, channels: 2, channelMask: 3,
      sourceBitsPerSample: 32, sourceValidBitsPerSample: 32 };
    const engine = {
      async request(_id, operation) {
        if (operation === 'source.createAudio') return { sourceId: 11, kind: 'audio' };
        if (operation === 'resource.close') { closeSource = true; return {}; }
        assert.fail(`No synthetic epoch or PCM activation is permitted: ${operation}`);
      },
      submitAudioPacket() { assert.fail('This selection fixture has no physical PCM.'); },
      async close() { return { closed: true }; },
    };
    const endpoint = {
      engine, commands: new NativeRtcCommands(engine), target: selected,
      source: { shareId: 'selected', instanceId: randomUUID() }, abort: new AbortController(),
      report: error => errors.push(error),
      audio: { maxBitrateBps: 128000, captureModule: {
        createPacketCapture(selection, onEvent) {
          selections.push(selection);
          const snapshot = () => ({ sessionId: 'modeled-selection', state: closeSource ? 'closed' : 'capturing', format });
          queueMicrotask(() => onEvent({ type: 'ready', sessionId: 'modeled-selection', format }));
          return { ready: Promise.resolve(snapshot()), closed, getStats: snapshot,
            async stop() { onEvent({ type: 'closed', snapshot: snapshot() }); closeCapture(snapshot()); return closed; } };
        },
      } },
      transport: { async addAudioSource(value) { publications.push(value); return { sourceId: value.sourceId }; } },
    };
    Object.setPrototypeOf(endpoint, NativeScreenEndpoint.prototype);
    await endpoint.startAudioSource();
    assert.deepEqual(selections, [selected.kind === 'monitor' ? { excludePid: process.pid, overflowMode: 'discontinue' }
      : { includeWindowId: selected.hwnd, expectedProcessId: selected.expectedProcessId, overflowMode: 'discontinue' }]);
    assert.equal(publications[0].syncGroup, endpoint.source.instanceId);
    assert.equal(endpoint.pcm.getStats().submitted, 0);
    assert.equal(endpoint.pcm.getStats().enabled, false);
    await endpoint.pcm.stop();
    assert.equal(closeSource, true);
    assert.deepEqual(errors, []);
  });
}

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: preview-only demand allocates no transport, publication or network frame`, async t => {
    const f = fixture({ role: 'publish', mode });
    assert.equal(f.endpoint.preserveAspectRatio, true);
    let captures = 0;
    t.mock.method(f.endpoint, 'startCapture', async () => { captures++; });
    await f.endpoint.ready;
    assert.equal(captures, 0);
    await f.endpoint.setDemand(0, true);
    assert.equal(captures, 1);
    assert.equal(f.endpoint.snapshot().demand, 0);
    assert.equal(f.endpoint.snapshot().previewDemand, true);
    assert.equal(f.endpoint.publication, undefined);
    assert.deepEqual(f.requests, ['source.createEncodedVideo']);
    f.endpoint.flow.packet({ frameId: 1, keyframe: true });
    assert.equal(f.endpoint.flow.snapshot().admitted, 0);
    assert.equal(f.endpoint.flow.snapshot().notWatched, 1);
    const closing = f.endpoint.setDemand(0, false);
    f.finish({ closed: true });
    await closing;
    assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
    assert.deepEqual(f.errors, []);
  });
}

test('SFU capture remains connected when ICE completes and stops admission on genuine disconnection', async t => {
  const f = fixture({ role: 'publish', mode: 'sfu' });
  t.mock.method(f.endpoint, 'startCapture', async () => {});
  await f.endpoint.ready;
  f.endpoint.broker.transports.set('send', { nativeId: 7 });
  f.endpoint.demand = 1;
  f.endpoint.sfuPublicationRequested = true;
  t.after(async () => {
    f.endpoint.broker.transports.delete('send');
    const closing = f.endpoint.close();
    f.finish({ closed: true });
    await closing;
    assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
  });
  for (const state of ['new', 'connecting', 'connected', 'completed', 'disconnected', 'connected', 'failed', 'closed']) {
    await f.endpoint.dispatch({ type: 'sfu.state', target: 7, data: { state } });
    assert.equal(f.endpoint.flow.snapshot().connected, state === 'connected' || state === 'completed', state);
  }
  await f.endpoint.dispatch({ type: 'sfu.state', target: 8, data: { state: 'completed' } });
  assert.equal(f.endpoint.connected(), false, 'A different transport cannot authorize capture admission.');
  assert.deepEqual(f.errors.map(error => error.code), ['ERR_NATIVE_SFU_TRANSPORT_FAILED'],
    'Only the genuine failure, once, fails the pipeline.');
});

class Clock {
  constructor() { this.now = 0; this.next = 1; this.tasks = new Map(); }
  setTimeout = (callback, delay) => {
    const id = this.next++;
    this.tasks.set(id, { callback, due: this.now + delay });
    return id;
  };
  clearTimeout = id => { this.tasks.delete(id); };
  advance(milliseconds) {
    this.now += milliseconds;
    for (const [id, task] of [...this.tasks].sort((left, right) => left[1].due - right[1].due)) {
      if (task.due > this.now) continue;
      this.tasks.delete(id);
      task.callback();
    }
  }
}

for (const role of ['publish', 'receive']) {
  const direction = role === 'publish' ? 'send' : 'recv';
  test(`SFU ${role}: a transport that fails, closes or stays disconnected fails its pipeline once`, async t => {
    for (const sequence of [['failed'], ['closed'], ['disconnected'], ['disconnected', 'connecting']]) {
      const clock = new Clock(), f = fixture({ role, mode: 'sfu', timers: clock });
      if (role === 'publish') t.mock.method(f.endpoint, 'startCapture', async () => {});
      await f.endpoint.ready;
      f.endpoint.broker.transports.set(direction, { nativeId: 7 });
      for (const state of ['new', 'connecting', 'connected', ...sequence])
        await f.endpoint.dispatch({ type: 'sfu.state', target: 7, data: { state } });
      if (sequence[0] === 'disconnected') {
        clock.advance(9999);
        assert.deepEqual(f.errors, [], 'A short disconnection can still recover.');
        clock.advance(1);
      }
      assert.deepEqual(f.errors.map(error => error.code), ['ERR_NATIVE_SFU_TRANSPORT_FAILED'], sequence.join());
      await f.endpoint.dispatch({ type: 'sfu.state', target: 7, data: { state: 'closed' } });
      assert.equal(f.errors.length, 1, 'One broken transport fails its pipeline once.');
      f.endpoint.broker.transports.delete(direction);
      const closing = f.endpoint.close();
      f.finish({ closed: true });
      await closing;
      assert.equal(clock.tasks.size, 0);
    }
  });

  test(`SFU ${role}: a reconnection within the grace period, other transports and retirement fail nothing`, async t => {
    const clock = new Clock(), f = fixture({ role, mode: 'sfu', timers: clock });
    if (role === 'publish') t.mock.method(f.endpoint, 'startCapture', async () => {});
    await f.endpoint.ready;
    f.endpoint.broker.transports.set(direction, { nativeId: 7 });
    for (const state of ['connected', 'disconnected', 'connecting', 'completed'])
      await f.endpoint.dispatch({ type: 'sfu.state', target: 7, data: { state } });
    clock.advance(60000);
    for (const state of ['disconnected', 'failed', 'closed'])
      await f.endpoint.dispatch({ type: 'sfu.state', target: 8, data: { state } });
    clock.advance(60000);
    assert.deepEqual(f.errors, []);
    await f.endpoint.dispatch({ type: 'sfu.state', target: 7, data: { state: 'disconnected' } });
    assert.equal(clock.tasks.size, 1);
    const closing = f.endpoint.close();
    // Retiring the endpoint closes its own transport; that closure is not a failure.
    await f.endpoint.dispatch({ type: 'sfu.state', target: 7, data: { state: 'closed' } });
    f.endpoint.broker.transports.delete(direction);
    f.finish({ closed: true });
    await closing;
    clock.advance(60000);
    assert.equal(clock.tasks.size, 0);
    assert.deepEqual(f.errors, []);
  });
}

test('a native error of one peer resource goes to that peer; engine-wide failures stay the pipeline\'s', async t => {
  const f = fixture({ role: 'publish', mode: 'p2p' });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  const offered = [];
  t.mock.method(f.endpoint.transport, 'handleEvent', event => {
    offered.push(event.target);
    return event.target === 5;
  });
  const failure = (target, terminal = true) => ({ type: 'error', target,
    data: { code: 'ERR_RTC_PEER', message: 'Peer resource failed.', status: 7, hresult: 0, terminal } });
  await f.endpoint.dispatch(failure(5));
  await assert.rejects(f.endpoint.dispatch(failure(6)), { code: 'ERR_RTC_PEER' }, 'An unowned resource is not a peer failure.');
  await assert.rejects(f.endpoint.dispatch(failure(0)), { code: 'ERR_RTC_PEER' }, 'Target 0 is the whole engine.');
  await f.endpoint.dispatch(failure(5, false));
  assert.deepEqual(offered, [5, 6]);
  assert.equal(f.diagnostics.length, 1);
});

test('P2P CONTROL resolves on enqueue, before its acknowledgement, and a failed delivery retires only that pair', async t => {
  const deliveries = [];
  const f = fixture({ role: 'publish', mode: 'p2p', send: (remote, control) => new Promise((resolve, reject) => {
    deliveries.push({ remote, control, resolve, reject });
  }) });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  const ice = candidate => ({ protocol: 'monky-native-screen-p2p', version: 1, callId: f.endpoint.source.instanceId,
    channelId: 'channel', connectionId: 'pair-1', generation: 1, type: 'ice', turn: 1, candidate, sdpMid: '0', sdpMLineIndex: 0 });
  await f.endpoint.broker.send('viewer', ice('candidate:1'));
  await f.endpoint.broker.send('viewer', ice('candidate:2'));
  assert.deepEqual(deliveries.map(delivery => [delivery.remote, delivery.control.candidate]),
    [['viewer', 'candidate:1'], ['viewer', 'candidate:2']], 'Both reached the carrier before any acknowledgement.');
  assert.throws(() => f.endpoint.broker.send('viewer', { ...ice('candidate:3'), sdpMid: null, sdpMLineIndex: null }),
    'Malformed CONTROL is still refused synchronously, before reaching the carrier.');
  assert.equal(deliveries.length, 2);
  const failure = Object.assign(new Error('The participant cannot receive this screen.'), { code: 'PERMISSION_DENIED' });
  deliveries[0].reject(failure);
  deliveries[1].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.errors, [failure]);
  assert.deepEqual(f.contexts, [{ callId: f.endpoint.source.instanceId, channelId: 'channel', remoteSessionId: 'viewer',
    connectionId: 'pair-1', generation: 1 }], 'The publisher retires exactly that viewer, as for a rejected send.');
  await assert.rejects(f.endpoint.broker.send('viewer', ice('candidate:4')), error => error === failure);
  assert.equal(deliveries.length, 2);
});

// A viewer that stops while its P2P peer is still being created, then watches the same pipeline again.
async function reconnectAfterCancelledConnect(t, { closeDuring }) {
  const f = fixture({ role: 'publish', mode: 'p2p' });
  t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
  await f.endpoint.ready;
  const gates = { connect: Promise.withResolvers(), configure: Promise.withResolvers() };
  const reached = { connect: Promise.withResolvers(), configure: Promise.withResolvers() };
  const received = [];
  let peerId = 0;
  t.mock.method(f.endpoint.broker, 'connect', async () => {
    reached.connect.resolve();
    await gates.connect.promise;
    return ++peerId;
  });
  t.mock.method(f.endpoint.broker, 'closePeer', async () => {});
  t.mock.method(f.endpoint.broker, 'receive', async (remote, control) => {
    received.push(control.connectionId);
    return { accepted: true };
  });
  const request = f.engine.request;
  t.mock.method(f.engine, 'request', async (id, operation, ...rest) => {
    if (operation !== 'peer.configureBitrate') return request(id, operation, ...rest);
    reached.configure.resolve();
    await gates.configure.promise;
    return {};
  });
  const pair = (connectionId, generation) => ({ connectionId, generation, iceServers: [] });
  const first = f.endpoint.connectPeer('viewer', pair('pair-1', 1));
  if (closeDuring === 'configure') gates.connect.resolve();
  await reached[closeDuring].promise;
  const closed = f.endpoint.closePeer('viewer');
  gates.connect.resolve();
  gates.configure.resolve();
  await assert.rejects(first, { name: 'AbortError' });
  await closed;
  gates.configure = Promise.withResolvers();
  const second = f.endpoint.connectPeer('viewer', pair('pair-2', 2));
  const control = f.endpoint.receiveControl('viewer', { protocol: 'monky-native-screen-p2p', version: 1,
    callId: f.endpoint.source.instanceId, channelId: 'channel', connectionId: 'pair-2', generation: 2,
    type: 'ice', turn: 1, candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 });
  return { f, gates, received, second, control };
}

test('a P2P connect cancelled before it returned leaves no refused readiness for the next connection', async t => {
  const { gates, received, second, control } = await reconnectAfterCancelledConnect(t, { closeDuring: 'connect' });
  gates.configure.resolve();
  assert.equal(await second, 2);
  assert.deepEqual(await control, { accepted: true }, 'The new pair\'s CONTROL reaches its broker.');
  assert.deepEqual(received, ['pair-2']);
});

test('preparation of a closed P2P connect cannot admit CONTROL before the next connection is prepared', async t => {
  const { gates, received, second, control } = await reconnectAfterCancelledConnect(t, { closeDuring: 'configure' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, [], 'CONTROL waits for the new peer\'s own preparation.');
  gates.configure.resolve();
  assert.equal(await second, 2);
  assert.deepEqual(await control, { accepted: true });
  assert.deepEqual(received, ['pair-2']);
});

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: an output-device change or repeated mute and volume do not renegotiate the audio Watch`, async t => {
    const f = fixture({ role: 'receive', mode, audio: true });
    const devices = [], applied = [];
    t.mock.method(f.endpoint.audioOutput.owner, 'start', async () => {});
    t.mock.method(f.endpoint.audioOutput.owner, 'setSinkId', async sinkId => { devices.push(sinkId); });
    t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
    await f.endpoint.ready;
    let failNext = false;
    const record = name => async (_target, ...values) => {
      if (failNext) { failNext = false; throw new Error('Modeled audio Watch failure.'); }
      applied.push([name, values.at(-1)]);
    };
    if (mode === 'p2p') {
      t.mock.method(f.endpoint.broker, 'getPeer', () => ({ status: 'open' }));
      t.mock.method(f.endpoint.broker, 'setAudioVolume', record('volume'));
      t.mock.method(f.endpoint.broker, 'setAudioMuted', record('muted'));
    } else {
      f.endpoint.audioConsumerId = 3;
      t.mock.method(f.endpoint.broker, 'setConsumerVolume', record('volume'));
      t.mock.method(f.endpoint.broker, 'setAudioMuted', record('muted'));
    }
    // The fixture's Watch started muted at volume 0.
    await f.endpoint.setAudioPreferences({ muted: true, volume: 0, sinkId: 'headphones' });
    await f.endpoint.setAudioPreferences({ muted: true, volume: 0 });
    assert.deepEqual(devices, ['headphones']);
    assert.deepEqual(applied, []);
    await f.endpoint.setAudioPreferences({ muted: false, volume: 0.5 });
    await f.endpoint.setAudioPreferences({ muted: false, volume: 0.5, sinkId: 'speakers' });
    assert.deepEqual(applied, [['volume', 0.5], ['muted', false]]);
    failNext = true;
    await assert.rejects(f.endpoint.setAudioPreferences({ muted: false, volume: 0.7 }), /Modeled audio Watch failure/);
    await f.endpoint.setAudioPreferences({ muted: false, volume: 0.7 });
    assert.deepEqual(applied.slice(2), [['volume', 0.7], ['muted', false]], 'A failed application is retried.');
    assert.deepEqual(devices, ['headphones', 'speakers']);
  });

  test(`${mode}: mute and volume sent with a rejected output change are still applied by the next request`, async t => {
    const f = fixture({ role: 'receive', mode, audio: true });
    const applied = [];
    t.mock.method(f.endpoint.audioOutput.owner, 'start', async () => {});
    t.mock.method(f.endpoint.audioOutput.owner, 'setSinkId', async sinkId => {
      if (sinkId === 'vanished') throw new Error('Requested device not found.');
    });
    t.after(async () => { f.finish({ closed: true }); await f.endpoint.close(); });
    await f.endpoint.ready;
    const record = name => async (_target, ...values) => { applied.push([name, values.at(-1)]); };
    if (mode === 'p2p') {
      t.mock.method(f.endpoint.broker, 'getPeer', () => ({ status: 'open' }));
      t.mock.method(f.endpoint.broker, 'setAudioVolume', record('volume'));
    } else {
      f.endpoint.audioConsumerId = 3;
      t.mock.method(f.endpoint.broker, 'setConsumerVolume', record('volume'));
    }
    t.mock.method(f.endpoint.broker, 'setAudioMuted', record('muted'));
    await assert.rejects(f.endpoint.setAudioPreferences({ muted: false, volume: 0.5, sinkId: 'vanished' }), /not found/);
    assert.deepEqual(applied, []);
    // The renderer restores the previous output with the same preferences, which never reached the receiver.
    await f.endpoint.setAudioPreferences({ muted: false, volume: 0.5, sinkId: '' });
    await f.endpoint.setAudioPreferences({ muted: false, volume: 0.5 });
    assert.deepEqual(applied, [['volume', 0.5], ['muted', false]]);
  });
}

test('public snapshots and a borrowed closed engine cannot forge local endpoint retirement', async () => {
  const engine = { request: async () => ({}), close: async () => ({ closed: true }) };
  const commands = new NativeRtcCommands(engine);
  await commands.closeEngine();
  assert.throws(() => assertNativeScreenEndpointLocallyClosed({
    engine, commands, closed: true, nativeClosed: true, snapshot: () => ({ closed: true, nativeClosed: true }),
  }), /original native screen endpoint/);
});

for (const mode of ['p2p', 'sfu']) {
  for (const missing of [null, 'cancel-first', 'encoderReleased', 'exit', 'processExit', 'eof', 'liveEof', 'forcedTermination', 'closed', 'unexited']) {
    test(`${mode}: source loss retires cleanly with complete host proof and releases an exited host otherwise (${missing ?? 'complete'})`, async () => {
      const f = fixture({ role: 'publish', mode });
      await f.endpoint.ready;
      const directory = path.resolve(__dirname, 'modeled-capture'), runId = 'a'.repeat(32);
      const host = new CaptureBridge({
        host: { kind: 'verified-native-screen-capture-host', executable: path.join(directory, 'host.exe'), sha256: 'a'.repeat(64) },
        runtime: { kind: 'verified-stock-obs-runtime', version: '32.1.1', stockDirectory: directory, binaryDirectory: directory },
        runId, runDirectory: path.join(directory, `monky-screen-capture-${runId}`),
        video: { width: 1920, height: 1080, fps: 120, bitrateKbps: 5000 },
        onPacket() {}, onNotice() {}, onError: error => f.endpoint.report(error),
      });
      f.endpoint.host = host;
      const failure = { code: 'ERR_SCREEN_CAPTURE_SOURCE_LOST', message: 'Selected window is no longer top-level' };
      if (missing === 'cancel-first') {
        f.endpoint.stopRequested = true;
        host.fail(new DOMException('Source monitor already requested retirement.', 'AbortError'));
      }
      host.receiveLive({ type: 'closed', value: { kind: 'closed', runId, failure } });
      Object.assign(host, {
        prepareStarted: true, closed: true, exit: { code: 1, signal: null }, processExit: { code: 1, signal: null },
        eof: { stdout: true, stderr: true }, liveEof: true, exited: Promise.resolve(),
        failure: { type: 'error', error: failure, retirement: { outputStopped: true, callbacksQuiesced: true,
          sourceReleased: true, encoderReleased: true, obsShutdownReturned: true }, observation: { outputPackets: 0 } },
      });
      host.liveFrames.closed = { packets: 0, failure };
      if (missing === 'encoderReleased') host.failure.retirement.encoderReleased = false;
      else if (missing === 'exit') host.exit.code = 0;
      else if (missing === 'processExit') host.processExit.code = 0;
      else if (missing === 'eof') host.eof.stdout = false;
      else if (missing === 'liveEof') host.liveEof = false;
      else if (missing === 'forcedTermination') host.forcedTermination = true;
      else if (missing === 'closed') host.closed = false;
      else if (missing === 'unexited') host.processExit = undefined;
      f.finish({ closed: true });
      if (missing === 'closed' || missing === 'unexited') {
        // Without an OS-reported exit, the host may still be capturing: ownership stays retained.
        await assert.rejects(f.endpoint.close(), /host did not prove retirement/);
        assert.equal(host.snapshot().nativeClosed, false);
        assert.throws(() => assertNativeScreenEndpointLocallyClosed(f.endpoint), /retains local media/);
      } else if (missing && missing !== 'cancel-first') {
        // The process exited, so its capture is gone even though its evidence is incomplete: the host
        // stays unproven and both failures are reported, but the endpoint no longer blocks Stop or a new share.
        await assert.rejects(f.endpoint.close(), error => /retirement reported failures/.test(error.message)
          && error.errors.some(cause => cause.code === 'ERR_SCREEN_CAPTURE_RETIREMENT'));
        assert.equal(host.snapshot().nativeClosed, false);
        assert.equal(f.endpoint.snapshot().closed, true);
        assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
        await f.endpoint.close();
        assert.ok(f.errors.some(error => error.code === failure.code), 'The source loss is still reported.');
      } else {
        await f.endpoint.close();
        assert.equal(host.snapshot().nativeClosed, true);
        assert.equal(f.endpoint.snapshot().closed, true);
        assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
        await f.endpoint.close();
        assert.deepEqual(f.errors.map(error => error.code), [failure.code], 'Source loss remains reported exactly once.');
        assert.equal(f.endpoint.snapshot().errors[0].code, failure.code);
      }
    });
  }
}

test('a capture host that crashes while retiring a hung AMF encoder no longer pins its endpoint', async () => {
  // Field log (38.1.0-beta): the encoder failed through the media pipe, then the host exited with
  // STATUS_HEAP_CORRUPTION before its terminal record. The share could neither stop nor restart.
  const f = fixture({ role: 'publish', mode: 'sfu' });
  await f.endpoint.ready;
  const directory = path.resolve(__dirname, 'modeled-capture'), runId = 'b'.repeat(32);
  const host = new CaptureBridge({
    host: { kind: 'verified-native-screen-capture-host', executable: path.join(directory, 'host.exe'), sha256: 'a'.repeat(64) },
    runtime: { kind: 'verified-stock-obs-runtime', version: '32.1.1', stockDirectory: directory, binaryDirectory: directory },
    runId, runDirectory: path.join(directory, `monky-screen-capture-${runId}`),
    video: { width: 1920, height: 1080, fps: 60, bitrateKbps: 8000 },
    onPacket() {}, onNotice() {}, onError: error => f.endpoint.report(error),
  });
  f.endpoint.host = host;
  const failure = { code: 'ERR_SCREEN_CAPTURE_ENCODER_INITIALIZATION',
    message: "[texture-amf-av1: 'Monky explicitly selected screen encoder'] amf_encode_tex: SubmitInput timed out: AMF_INPUT_FULL" };
  host.receiveLive({ type: 'closed', value: { kind: 'closed', runId, failure } });
  Object.assign(host, {
    prepareStarted: true, closed: true, exit: { code: 0xC0000374, signal: null }, processExit: { code: 0xC0000374, signal: null },
    eof: { stdout: true, stderr: true }, liveEof: true, exited: Promise.resolve(),
  });
  host.liveFrames.closed = { packets: 0, failure };
  f.finish({ closed: true });
  await assert.rejects(f.endpoint.close(), error => error instanceof AggregateError
    && /retirement reported failures/.test(error.message));
  assert.equal(host.snapshot().nativeClosed, false, 'A crash is never recorded as proven native retirement.');
  assert.deepEqual(host.snapshot().processExit, { code: 0xC0000374, signal: null });
  assert.equal(f.endpoint.snapshot().closed, true);
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
  assert.ok(f.errors.some(error => error.code === failure.code), 'The encoder failure stays visible in diagnostics.');
});

test('owned-directory cleanup failure retains the endpoint and Retry drains it using the original engine proof', async t => {
  const f = fixture();
  await f.endpoint.ready;
  f.endpoint.directoryCreated = true;
  let attempts = 0;
  t.mock.method(f.endpoint, 'removeOwnedDirectory', async () => {
    if (++attempts === 1) throw new Error('Owned directory still in use');
    f.endpoint.directoryRemoved = true;
  });
  const closing = assert.rejects(f.endpoint.close(), /retirement reported failures/);
  f.finish({ closed: true });
  await closing;
  assert.equal(f.endpoint.snapshot().closed, false);
  await f.endpoint.close();
  assert.equal(attempts, 2);
  assert.equal(f.closeCalls(), 1);
  assert.equal(f.endpoint.snapshot().closed, true);
});

test('a reported shutdown error is not replayed after the original endpoint proves every owner retired', async t => {
  const f = fixture({ role: 'publish' });
  await f.endpoint.ready;
  const closeFlow = f.endpoint.flow.close.bind(f.endpoint.flow);
  t.mock.method(f.endpoint.flow, 'close', async () => {
    await closeFlow();
    throw new Error('Encoded flow reported its shutdown failure');
  });
  const closing = assert.rejects(f.endpoint.close(), /retirement reported failures/);
  f.finish({ closed: true });
  await closing;
  assert.equal(f.endpoint.snapshot().closed, true);
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
  await f.endpoint.close();
  assert.equal(f.closeCalls(), 1);
});

test('local retirement waits for its own native close and ignores writable success-shaped fields', async () => {
  const f = fixture();
  await f.endpoint.ready;
  f.endpoint.nativeClosed = true;
  f.endpoint.closed = true;
  assert.throws(() => assertNativeScreenEndpointLocallyClosed(f.endpoint), /retains local media/);
  const closing = f.endpoint.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.closeCalls(), 1);
  assert.throws(() => assertNativeScreenEndpointLocallyClosed(f.endpoint), /retains local media/);
  f.finish({ closed: true });
  await closing;
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
  assert.deepEqual(f.errors, []);
});

test('composition failure after native allocation returns a failed owner with a genuine cleanup path', async () => {
  const f = fixture({ incomplete: true });
  await assert.rejects(f.endpoint.ready, /Native presentation requires/);
  const closing = f.endpoint.close();
  f.finish({ closed: true });
  await closing;
  assert.equal(f.closeCalls(), 1);
  assert.equal(f.errors.length, 1);
  assert.doesNotThrow(() => assertNativeScreenEndpointLocallyClosed(f.endpoint));
});
