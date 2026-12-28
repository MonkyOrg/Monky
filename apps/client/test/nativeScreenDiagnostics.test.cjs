'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { rtpReports, decoderObservations } = require('../native/screen-share/runtime/nativeVideoDiagnostics.cjs');

function load(name) {
  const filename = path.resolve(__dirname, '..', 'src', 'renderer', 'core', 'webrtc', `${name}.ts`);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInThisContext(`(function(exports) { ${compiled}\n})`, { filename })(exports);
  return exports;
}
const { VideoDiagnosticsSampler } = load('videoDiagnostics');
const { NativeDecoderDiagnosticsSampler } = load('nativeDecoderDiagnostics');
const rtc = (timestamp, framesEncoded, bytesSent) => [
  { id: 'codec', type: 'codec', timestamp, mimeType: 'video/H264', sdpFmtpLine: 'profile-level-id=4d0033' },
  { id: 'video', type: 'outbound-rtp', kind: 'video', timestamp, framesEncoded, framesSent: framesEncoded,
    bytesSent, codecId: 'codec', frameWidth: 1920, frameHeight: 1080 },
];
const observation = (sessionId, completedCallbacks, observedAtSteadyUs) => ({
  sessionId, completedCallbacks, observedAtSteadyUs, snapshotCopyMs: 0.05,
  clock: 'process-steady-clock', counterScope: 'decoder-worker-lifetime',
});
const reportMap = rows => new Map(rows.map(row => [row.id, row]));

function endpointDiagnosticsFixture(snapshot) {
  const { NativeScreenEndpoint } = require('../native/screen-share/runtime/nativeEndpoint.cjs');
  const errors = [];
  const endpoint = Object.assign(Object.create(NativeScreenEndpoint.prototype), {
    abort: new AbortController(), mode: 'p2p', role: 'receive',
    pipelineId: require('node:crypto').randomUUID(),
    profile: { width: 1280, height: 720, fps: 30, maxBitrateKbps: 2000 },
    connections: new Map(), broker: {}, engine: { snapshot: () => snapshot },
    onDiagnostic: error => errors.push(error),
  });
  return { endpoint, errors };
}

test('pending native diagnostics retire before stale stats errors can be reported', async () => {
  const f = endpointDiagnosticsFixture({ state: 'ready', mf: { decoders: [] } });
  let reject;
  const pendingStats = new Promise((_, no) => { reject = no; });
  f.endpoint.connections.set('viewer', {});
  f.endpoint.broker = { getPeer: () => ({ status: 'open' }), getStats: () => pendingStats };
  const work = f.endpoint.diagnostics();
  f.endpoint.stopRequested = true;
  reject(new Error('Stats owner was closed.'));
  await assert.rejects(work, { name: 'AbortError' });
  assert.deepEqual(f.errors, []);
});

test('native actor retirement makes decoder diagnostics unavailable without inventing counters', async () => {
  for (const state of ['closing', 'closed']) {
    const f = endpointDiagnosticsFixture({ state, ready: false, mf: null });
    await assert.rejects(f.endpoint.diagnostics(), { name: 'AbortError' });
    assert.deepEqual(f.errors, []);
  }
});

test('unpublished startup decoder observations are unavailable, while active malformed snapshots report errors', async () => {
  const starting = endpointDiagnosticsFixture({
    state: 'starting', ready: false, mf: null, activeReceiverRoutes: 0, failure: null,
  });
  const result = await starting.endpoint.diagnostics();
  assert.deepEqual(result.decoders, []);
  assert.equal(result.readErrors, 1);
  assert.deepEqual(starting.errors, []);
  for (const mf of [null, {}, { decoders: 'malformed' }]) {
    const active = endpointDiagnosticsFixture({ state: 'ready', ready: true, mf, activeReceiverRoutes: 1 });
    active.endpoint.firstFrame = true;
    assert.equal((await active.endpoint.diagnostics()).readErrors, 1);
    assert.equal(active.errors.length, 1);
  }
});

test('native RTC microseconds are normalized once and measured rates never come from the requested profile', () => {
  const sampler = new VideoDiagnosticsSampler(), target = {};
  const limits = { encodings: [{ maxBitrate: 2000000, maxFramerate: 30 }] };
  const first = rtpReports(rtc(1000000, 100, 1000));
  assert.equal(first[0].timestamp, 1000);
  const baseline = sampler.sampleOutbound(target, reportMap(first), limits, 'actual-source')[0];
  assert.equal(baseline.fps, null);
  assert.equal(baseline.bitrateKbps, null);
  const measured = sampler.sampleOutbound(target, reportMap(rtpReports(rtc(2000000, 220, 201000))), limits, 'actual-source')[0];
  assert.equal(measured.intervalMs, 1000);
  assert.equal(measured.fps, 120);
  assert.equal(measured.sentFps, 120);
  assert.equal(measured.bitrateKbps, 1600);
  assert.equal(measured.maxFramerate, 30);
  assert.equal(measured.maxBitrateKbps, 2000);
  assert.equal(measured.width, 1920);
  assert.equal(measured.codec, 'H264');
});

test('native stats preserve unavailable fields and reject malformed counts without exposing network addresses', () => {
  const rows = rtpReports([
    ...rtc(1000000, 1, 10),
    { id: 'private-candidate', type: 'local-candidate', address: '192.0.2.10', timestamp: 1000000 },
    { id: 'pair', type: 'candidate-pair', timestamp: 1000000, currentRoundTripTime: 0.015,
      address: '192.0.2.11', credential: 'not-a-real-secret' },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(Object.hasOwn(rows[1], 'encoderImplementation'), false);
  assert.equal(JSON.stringify(rows).includes('192.0.2.'), false);
  assert.equal(JSON.stringify(rows).includes('credential'), false);
  assert.throws(() => rtpReports(rtc(1000000, -1, 10)));
  assert.throws(() => rtpReports([null]), /invalid stats record/);
  assert.throws(() => rtpReports({ guessedFrameRate: 120 }), /bounded stats array/);
});

test('codec IDs containing negotiated bitrate parameters preserve their RTP references without relaxing identity bounds', () => {
  const codecId = 'RTCCodec_video_H264_packetization-mode=1;profile-level-id=4d0033;level-asymmetry-allowed=1;'
    + 'x-google-start-bitrate=5000;x-google-max-bitrate=20000';
  assert.ok(codecId.length > 128);
  const rows = rtpReports(rtc(1000000, 120, 500000).map(row =>
    row.type === 'codec' ? { ...row, id: codecId } : { ...row, codecId }));
  assert.equal(rows[0].id, codecId);
  assert.equal(rows[1].codecId, codecId);
  const sampler = new VideoDiagnosticsSampler();
  assert.equal(sampler.sampleOutbound({}, reportMap(rows), { encodings: [] }, 'actual-source')[0].codec, 'H264');
  for (const id of ['', 'x'.repeat(2049), '\u00e1'.repeat(1025), 'codec\0forged'])
    assert.throws(() => rtpReports([{ ...rows[0], id }]));
  const { nativeScreenCallSchema } = require('@monky/shared');
  assert.equal(nativeScreenCallSchema.shape.sessionId.safeParse('x'.repeat(129)).success, false);
});

test('native decoder observations keep each worker clock and lifetime counter rather than getter time', () => {
  const workers = decoderObservations({ decoders: [{
    sessionId: 7, diagnostics: { clock: 'process-steady-clock', counterScope: 'decoder-worker-lifetime',
      observedAtSteadyUs: 1000000, snapshotCopyMs: 0.05, output: { outcomes: { 'callback-completed': 100 } },
      javascriptGetterAtMs: 9000000 },
  }] });
  assert.deepEqual(workers, [observation(7, 100, 1000000)]);
  const sampler = new NativeDecoderDiagnosticsSampler(), target = {};
  assert.equal(sampler.sample(target, workers).fps, null);
  const result = sampler.sample(target, [observation(7, 220, 2000000)]);
  assert.ok(result.fps > 119.98 && result.fps < 120);
  assert.ok(result.upperBoundFps > 120 && result.upperBoundFps < 120.02);
  const cached = sampler.sample(target, [observation(7, 220, 2000000)]);
  assert.equal(cached.fps, null);
  assert.equal(cached.reason, 'cached-observation');
  assert.throws(() => sampler.sample(target, [observation(7, 221, 2000000)]), /inconsistent/);
  assert.equal(sampler.sample(target, [observation(7, 340, 3000000)]).fps, null);
});

test('VideoToolbox uses the same per-worker completed-callback observation contract', () => {
  const snapshot = { backend: 'VideoToolbox', decodedGpuFrames: 900, decoders: [
    { sessionId: 2, hardwareExecutionObserved: true, diagnostics: {
      observedAtSteadyUs: 1230000, snapshotCopyMs: 0.05, clock: 'process-steady-clock',
      counterScope: 'decoder-worker-lifetime', output: { outcomes: { 'callback-completed': 123 } },
    } },
    { sessionId: 3, hardwareExecutionObserved: false, diagnostics: {
      observedAtSteadyUs: 1230000, snapshotCopyMs: 0.05, clock: 'process-steady-clock',
      counterScope: 'decoder-worker-lifetime', output: { outcomes: { 'callback-completed': 77 } },
    } },
  ] };
  assert.deepEqual(decoderObservations(snapshot), [observation(2, 123, 1230000), observation(3, 77, 1230000)]);
});

test('native decoder replacement, transition and retirement cannot reuse a previous worker baseline', () => {
  const sampler = new NativeDecoderDiagnosticsSampler(), target = {}, other = {};
  sampler.sample(target, [observation(1, 100, 1000000)]);
  assert.equal(sampler.sample(other, [observation(1, 220, 2000000)]).fps, null);
  assert.equal(sampler.sample(target, [observation(2, 5, 2000000)]).reason, 'first-observation');
  assert.equal(sampler.sample(target, [observation(2, 125, 3000000), observation(3, 1, 3000000)]).reason, 'transition');
  assert.equal(sampler.sample(target, [observation(2, 245, 4000000)]).fps, null);
  sampler.retainTargets(new Set());
  assert.equal(sampler.sample(target, [observation(2, 365, 5000000)]).fps, null);
  assert.equal(sampler.sample(target, []).reason, 'unavailable');
});

function loadMain(name) {
  const filename = path.resolve(__dirname, '..', 'src', 'main', 'nativeScreen', `${name}.ts`);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.runInThisContext(`(function(exports) { ${compiled}\n})`, { filename })(exports);
  return exports;
}

test('a native share is logged degraded only after repeated render lag, recovered after repeated good intervals', () => {
  const { PublishQualityMonitor } = loadMain('publishHealth');
  const logs = [];
  let now = 0;
  const monitor = new PublishQualityMonitor((message, data, level) => logs.push({ message, data, level }), () => now);
  const counters = { rendered: 0, lagged: 0, packets: 0, observed: 0 };
  const sample = (lagged, { capturePaused = false } = {}) => {
    now += 2000;
    counters.rendered += 120; counters.lagged += lagged; counters.packets += 120 - lagged; counters.observed += 120 - lagged;
    return monitor.sample({
      health: { obsTotalFrames: counters.rendered, obsLaggedFrames: counters.lagged, encoderTotalFrames: counters.rendered,
        encoderSkippedFrames: 0, outputPackets: counters.packets, outputBytes: counters.packets * 1000, keyframes: 2 },
      sender: { observed: counters.observed, admitted: counters.observed, awaitingIdr: 0, inputBackpressure: 0,
        keyframeRequests: 0, nativeRecoveryRequests: 0, bitrateSettingsUpdates: 0, sourcePausedPackets: 0,
        settingsKbps: 6000, allocationKbps: 7000, capturePaused, paused: false },
      video: { fps: 60, maxBitrateKbps: 8000 },
    });
  };
  assert.equal(sample(0), null, 'The first report is only a baseline.');
  assert.equal(sample(30).renderLagPct, 25);
  assert.deepEqual(logs, [], 'One bad interval is a hiccup, not an episode.');
  const degraded = sample(30);
  assert.equal(degraded.encodedFps, 45);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].message, 'publish-quality degraded');
  assert.equal(logs[0].level, 'WARN');
  assert.deepEqual(logs[0].data.reasons, ['render-lag', 'low-fps']);
  assert.equal(logs[0].data.allocationKbps, 7000);
  assert.equal(sample(0, { capturePaused: true }), null, 'A hidden source sends nothing on purpose.');
  sample(0); sample(0);
  assert.equal(logs.length, 1);
  sample(0);
  assert.equal(logs[1].message, 'publish-quality recovered');
  assert.deepEqual(logs[1].data.reasons, ['render-lag', 'low-fps']);
  assert.equal(logs[1].data.renderLagPct, 25);
  // A restarted host starts its counters over: that interval measures nothing.
  counters.rendered = 0; counters.lagged = 0; counters.packets = 0; counters.observed = 0;
  assert.equal(sample(0), null);
  monitor.reset();
  assert.equal(logs.at(-1).message, 'publish-quality summary');
  assert.equal(logs.at(-1).data.episodes, 1);
  assert.deepEqual(logs.at(-1).data.reasons, ['render-lag:2', 'low-fps:2']);
  monitor.reset();
  assert.equal(logs.filter(log => log.message === 'publish-quality summary').length, 1, 'Reset is idempotent.');
});
