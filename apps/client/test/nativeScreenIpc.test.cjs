'use strict';

// Device-free IPC boundaries; the production publisher/subscription controllers
// run against a modeled endpoint. Native retirement is exercised by nativeAvSmoke.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { finished } = require('node:stream/promises');
const ts = require('typescript');
const shared = require('@monky/shared');
const runtime = require('../native/screen-share/index.cjs');
const { loadMain } = require('./mainModules.cjs');
const policy = loadMain('screenEncodingPolicy');
const encodingCache = loadMain('screenEncodingCache');
const occlusion = loadMain('browserOcclusion');
const tick = () => new Promise(resolve => setImmediate(resolve));
/**
 * Main checks a shared Windows source every 250 ms, sampling browser occlusion every fourth check. A test that
 * follows those checks calls this before creating its fixture, since Main modules take their timers when loaded,
 * and advances the mocked interval with the returned `elapse(ms)`: one check at a time, settling the promise work
 * each check starts, as real time would, but independent of how busy the machine is.
 */
const SOURCE_CHECK_MS = 250;
const sourceChecks = t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  return async ms => {
    for (let remaining = ms; remaining > 0; remaining -= SOURCE_CHECK_MS) {
      t.mock.timers.tick(Math.min(remaining, SOURCE_CHECK_MS));
      await tick();
    }
  };
};
const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};
const video = { width: 1920, height: 1080, fps: 120, maxBitrateKbps: 20000 };
const nvencProbeDiagnostic = 'NVENC nvEncGetEncodeCaps NV_ENC_CAPS_WIDTH_MAX(16) status=8(NV_ENC_ERR_INVALID_PARAM)'
  + ' value=-1 required=1920 capsVersion=1073807361; api=12.2'
  + '; nvEncGetEncodeGUIDCount(status=0,count=2); nvEncGetEncodeGUIDs(status=0,returned=2,H264=1)'
  + '; nvEncGetEncodeProfileGUIDCount(status=0,count=3); nvEncGetEncodeProfileGUIDs(status=0,returned=3,Main=1)'
  + '; nvEncGetInputFormatCount(status=0,count=4); nvEncGetInputFormats(status=0,returned=4,NV12=1)'
  + '; NV_ENC_CAPS_SUPPORT_DYN_BITRATE_CHANGE=1'
  + '; NVENC nvEncDestroyEncoder status=20(NV_ENC_ERR_RESOURCE_NOT_REGISTERED) retirement=unconfirmed';
const h264ColorDiagnostic = 'External H264 must retain the admitted BT.709 limited-range mode:'
  + ' fullRange=1, primaries=6, transfer=6, matrix=6';
const audio = { sinkId: 'selected-output', muted: false, volume: 1 };
const monitorTarget = {
  kind: 'monitor', deviceId: String.raw`\\?\DISPLAY#SELECTED#ONE`, deviceName: String.raw`\\.\DISPLAY2`,
  bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
};
const monitorId = `native-monitor:${'a'.repeat(64)}`;

test('encoding policy prefers initialized hardware AV1, then H264, then visible software H264', async () => {
  const compiled = ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf', 'obs_nvenc_h264_tex', 'obs_x264', 'monky_aom_av1'];
  for (const accepted of ['obs_nvenc_av1_tex', 'obs_nvenc_h264_tex', 'obs_x264']) {
    const tried = [];
    const selected = await policy.selectScreenEncoding('automatic', 'software', 'av1', compiled, async value => {
      tried.push(value.encoder);
      if (value.encoder !== accepted) throw Object.assign(new Error('Unsupported selected adapter/profile'),
        { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
    });
    assert.equal(selected.selection.encoder, accepted);
    assert.equal(selected.selection.codec, accepted.includes('av1') ? 'av1' : 'h264');
    assert.equal(selected.fallback, accepted === 'obs_x264');
    assert.equal(selected.hardware.available, accepted !== 'obs_x264');
    // The technical reason stays for the log; the code behind it is what the fallback notice explains (#490).
    assert.deepEqual(selected.hardware.codes, accepted === 'obs_x264' ? ['ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED'] : undefined);
    assert.deepEqual(tried, compiled.slice(0, compiled.indexOf(accepted) + 1));
  }
});

test('the screen format is only an H.264 profile and never narrows the codec (#890)', async () => {
  assert.equal(policy.screenH264Profile('av1', 'compatible'), undefined);
  assert.equal(policy.screenH264Profile('av1', 'main'), undefined);
  assert.equal(policy.screenH264Profile('av1', undefined), undefined);
  assert.equal(policy.screenH264Profile('h264', 'compatible'), 'constrained-baseline');
  assert.equal(policy.screenH264Profile('h264', 'main'), 'main');
  assert.equal(policy.screenH264Profile('h264', undefined), 'main');
  const compiled = ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf', 'obs_nvenc_h264_tex', 'obs_x264', 'monky_aom_av1'];
  const tried = [];
  const selected = await policy.selectScreenEncoding('automatic', 'hardware', 'h264', compiled,
    async value => { tried.push(value.encoder); });
  assert.deepEqual(tried, ['av1_texture_amf']);
  assert.equal(selected.selection.codec, 'av1');
  const manual = await policy.selectScreenEncoding('manual', 'hardware', 'av1', compiled, async () => {});
  assert.equal(manual.selection.codec, 'av1');
});

test('macOS keeps Automatic on hardware H264 and exposes AV1 only as explicit native software', async () => {
  const encoders = ['apple_vt_h264', 'apple_vt_h264_software', 'monky_aom_av1'];
  const tried = [];
  const probe = async selection => { tried.push(selection.encoder); };
  const automatic = await policy.selectScreenEncoding('automatic', 'software', 'av1', encoders, probe);
  assert.equal(automatic.selection.encoder, 'apple_vt_h264');
  assert.deepEqual(tried.splice(0), ['apple_vt_h264']);
  const software = await policy.selectScreenEncoding('manual', 'software', 'av1', encoders, probe, false);
  assert.deepEqual(software.selection, { mode: 'software', codec: 'av1', encoder: 'monky_aom_av1' });
  assert.deepEqual(tried.splice(0), ['monky_aom_av1']);
  const hardware = await policy.selectScreenEncoding('manual', 'hardware', 'av1', encoders, probe);
  assert.equal(hardware.selection, null);
  assert.deepEqual(tried, []);
  const fallback = await policy.selectScreenEncoding('automatic', 'hardware', 'auto', encoders, async selection => {
    if (selection.mode === 'hardware')
      throw Object.assign(new Error('No hardware encoder for this profile.'), { code: 'ERR_MAC_VIDEO_ENCODER_UNSUPPORTED' });
  });
  assert.equal(fallback.selection.encoder, 'apple_vt_h264_software');
  assert.equal(fallback.fallback, true);
});

test('manual software remains software and manual hardware AV1 never switches mode or codec', async () => {
  const compiled = ['obs_nvenc_av1_tex', 'obs_nvenc_h264_tex', 'obs_x264', 'monky_aom_av1'];
  for (const codec of ['h264', 'av1']) {
    const tried = [];
    const result = await policy.selectScreenEncoding('manual', 'software', codec, compiled,
      async selection => { tried.push(selection.encoder); }, false);
    assert.equal(result.selection.mode, 'software');
    assert.equal(result.selection.codec, codec === 'av1' ? 'av1' : 'h264');
    assert.equal(result.fallback, false);
    assert.deepEqual(tried, [codec === 'av1' ? 'monky_aom_av1' : 'obs_x264']);
  }
  const tried = [];
  const result = await policy.selectScreenEncoding('manual', 'hardware', 'av1', compiled, async selection => {
    tried.push(selection.encoder);
    if (selection.mode === 'hardware')
      throw Object.assign(new Error('AV1 unsupported'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
  });
  assert.deepEqual(tried, ['obs_nvenc_av1_tex']);
  assert.equal(result.selection, null);
  assert.equal(result.fallback, false);
  assert.match(result.reason, /AV1 unsupported/);
});

test('proven AMF MaxLevel insufficiency permits visible software fallback after hardware candidates are exhausted', async () => {
  const message = 'AMF H264 requires level_idc=60 for 3840x2160@120; selected adapter/runtime reports MaxLevel=52.';
  const unsupported = Object.assign(new Error(message), { code: 'ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED' });
  assert.equal(policy.isUnsupportedScreenEncoder(unsupported), true);
  for (const strategy of ['automatic', 'manual']) {
    const tried = [];
    const result = await policy.selectScreenEncoding(strategy, 'hardware', 'h264',
      ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'], async selection => {
        tried.push(selection.encoder);
        if (selection.encoder === 'av1_texture_amf')
          throw Object.assign(new Error('AV1 unsupported'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
        if (selection.encoder === 'h264_texture_amf') throw unsupported;
      });
    assert.deepEqual(tried, strategy === 'automatic'
      ? ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'] : ['h264_texture_amf']);
    assert.deepEqual(result.selection, strategy === 'automatic' ? { mode: 'software', codec: 'h264', encoder: 'obs_x264' } : null);
    assert.deepEqual(result.hardware, { available: false, reason: message, codes: ['ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED'] });
    assert.equal(result.fallback, strategy === 'automatic');
  }
});

test('missing or invalid AMF capability and unconfirmed teardown cannot masquerade as an unsupported level', async () => {
  const unsupported = Object.assign(new Error('AMF MaxLevel=52 is insufficient'), { code: 'ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED' });
  const errors = [
    Object.assign(new Error('AMF MaxLevel capability was missing'), { code: 'ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE' }),
    Object.assign(new Error('AMF returned invalid MaxLevel=0'), { code: 'ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE' }),
    Object.assign(new AggregateError([unsupported, new Error('AMF retirement failed')], 'Retirement is unconfirmed'),
      { code: 'ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED' }),
  ];
  for (const error of errors) {
    assert.equal(policy.isUnsupportedScreenEncoder(error), false);
    const tried = [];
    await assert.rejects(policy.selectScreenEncoding('manual', 'hardware', 'h264', ['h264_texture_amf', 'obs_x264'],
      async selection => { tried.push(selection.encoder); throw error; }), failure => failure === error);
    assert.deepEqual(tried, ['h264_texture_amf']);
  }
});

test('driver, runtime, timeout, cancellation and retirement failures never silently select software', async () => {
  const compiled = ['obs_nvenc_av1_tex', 'obs_nvenc_h264_tex', 'obs_x264'];
  for (const error of [new Error('Driver crashed'), Object.assign(new Error('Timeout'), { code: 'ERR_TIMEOUT' }),
    new DOMException('Cancelled', 'AbortError'), new AggregateError([
      Object.assign(new Error('Unsupported'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' }),
      new Error('Native retirement failed'),
    ])]) {
    const tried = [];
    await assert.rejects(policy.selectScreenEncoding('automatic', 'hardware', 'auto', compiled, async selection => {
      tried.push(selection.encoder); throw error;
    }), failure => failure === error);
    assert.deepEqual(tried, ['obs_nvenc_av1_tex']);
  }
});

test('Automatic can verify H264 hardware after a retired AV1 initialization failure without selecting software', async () => {
  const compiled = ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf', 'obs_nvenc_h264_tex', 'obs_x264'];
  const failure = Object.assign(new Error('AMF AV1 source-free probe; CreateComponent(AV1) status=1'),
    { code: 'ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE' });
  const tried = [], diagnostics = [];
  const result = await policy.selectScreenEncoding('automatic', 'hardware', 'auto', compiled,
    async selection => {
      tried.push(selection.encoder);
      if (selection.encoder === 'av1_texture_amf') throw failure;
      if (selection.encoder === 'obs_nvenc_av1_tex')
        throw Object.assign(new Error('Unsupported selected adapter'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
      assert.equal(selection.encoder, 'h264_texture_amf');
    }, true, (selection, error, outcome) => diagnostics.push({ selection, error, outcome }));
  assert.deepEqual(tried, ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf']);
  assert.equal(result.selection.encoder, 'h264_texture_amf');
  assert.equal(result.selection.mode, 'hardware');
  assert.equal(result.fallback, false);
  assert.deepEqual(result.hardware, { available: true, reason: null });
  // Every refused candidate is reported once, with why it was left behind.
  assert.deepEqual(diagnostics.map(value => [value.selection.encoder, value.outcome]),
    [['av1_texture_amf', 'next-candidate'], ['obs_nvenc_av1_tex', 'unsupported']]);
  assert.equal(diagnostics[0].error, failure);
});

test('unresolved hardware initialization errors forbid automatic Software and uncertain retirement stops all probing', async () => {
  const failure = Object.assign(new Error('AMF component initialization failed'),
    { code: 'ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE' });
  const compiled = ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'];
  const tried = [], diagnostics = [];
  await assert.rejects(policy.selectScreenEncoding('automatic', 'hardware', 'auto', compiled,
    async selection => {
      tried.push(selection.encoder);
      if (selection.encoder === 'av1_texture_amf') throw failure;
      throw Object.assign(new Error('Unsupported profile'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
    }, true, (_selection, error, outcome) => diagnostics.push([error, outcome])), error => error === failure);
  assert.deepEqual(tried, ['av1_texture_amf', 'h264_texture_amf']);
  assert.deepEqual(diagnostics.map(([, outcome]) => outcome), ['next-candidate', 'unsupported']);
  assert.equal(diagnostics[0][0], failure);
  const pending = Object.assign(new AggregateError([failure, new Error('Retirement pending')]),
    { code: failure.code });
  const blocked = [];
  await assert.rejects(policy.selectScreenEncoding('automatic', 'hardware', 'auto', compiled,
    async selection => { blocked.push(selection.encoder); throw pending; }, true,
    () => assert.fail('An unretired probe cannot be treated as a candidate failure')), error => error === pending);
  assert.deepEqual(blocked, ['av1_texture_amf']);
});

test('explicit software is usable despite a visibly reported hardware driver error', async () => {
  const refusals = [];
  const result = await policy.selectScreenEncoding('manual', 'software', 'h264', ['obs_nvenc_h264_tex', 'obs_x264'],
    async selection => { if (selection.mode === 'hardware') throw new Error('Driver initialization failed'); }, true,
    (selection, error, outcome) => refusals.push([selection.encoder, error.message, outcome]));
  assert.deepEqual(refusals, [['obs_nvenc_h264_tex', 'Driver initialization failed', 'failed']],
    'The driver error behind explicit Software is reported, so Main logs it.');
  assert.equal(result.selection.encoder, 'obs_x264');
  assert.equal(result.hardware.error, true);
  assert.match(result.hardware.reason, /Driver initialization failed/);
  assert.equal(result.fallback, false);
});

test('Manual rejects Auto codec and unavailable software AV1 never probes H264 or hardware during admission', async () => {
  const compiled = ['av1_texture_amf', 'monky_aom_av1', 'obs_x264'];
  await assert.rejects(policy.selectScreenEncoding('manual', 'software', 'auto', compiled, async () => {
    assert.fail('Invalid Manual requests must not start discovery');
  }), /exact codec/);
  for (const encoders of [compiled, ['av1_texture_amf', 'obs_x264']]) {
    const tried = [];
    const result = await policy.selectScreenEncoding('manual', 'software', 'av1', encoders, async selection => {
      tried.push(selection.encoder);
      throw Object.assign(new Error('Software AV1 unsupported for this profile'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
    }, false);
    assert.equal(result.selection, null);
    assert.equal(result.fallback, false);
    assert.deepEqual(tried, encoders.includes('monky_aom_av1') ? ['monky_aom_av1'] : []);
  }
});

function fixture(t, { gpu, directory, role = 'publisher', platform = 'win32',
  encoder = 'h264_texture_amf', probeFailure, probeFailureBeforeSpawn, probeStop,
  probeVerified = true, probeRetires = true, probeStopReportsFailure = false, logger, packetCapture,
  compiledEncoders = [encoder],
  encodingProbe, arch = 'x64', profileAlias = false } = {}) {
  // A modeled junction: the profile Electron reports resolves to another physical folder.
  const profile = path.join(__dirname, profileAlias ? 'modeled-linked-profile' : 'modeled-native-profile');
  const physicalProfile = path.join(__dirname, 'modeled-native-profile');
  const handlers = new Map(), sent = [], endpoints = [], selections = [], errors = [], captures = [], directories = [];
  const probes = [], removedDirectories = [], logs = [], ports = [], encodingProbes = [];
  const retiredMacProbes = new WeakSet();
  const sharedMacChild = Object.assign(new EventEmitter(), { pid: 90000 });
  const encoderMode = id => ['obs_x264', 'monky_aom_av1', 'apple_vt_h264_software'].includes(id) ? 'software' : 'hardware';
  const encoderCodec = id => id.includes('av1') ? 'av1' : 'h264';
  let target = { kind: 'window', hwnd: 12345, expectedProcessId: 56789,
    expectedProcessCreationTime100ns: '123456789' }, frameDestroyed = false, contentDestroyed = false;
  let windowOpen = true, windowPaused = false, creationTime = '123456789';
  let windowProcessPath = null, windowOccluded = null;
  // 'frozen' keeps the frame count, 'painting' adds frames on every read.
  let frameProbeMode = 'frozen', nextFrameProbe = 1;
  const frameProbes = new Map();
  // Modeled process snapshot: child process → the process that started it.
  const processParents = new Map();
  let processSnapshotError = null;
  let focused = true;
  let monitor = structuredClone(monitorTarget), monitorReads = 0;
  const frame = { url: 'file:///C:/monky-test/index.html', detached: false, isDestroyed: () => frameDestroyed, postMessage() {} };
  const contents = new EventEmitter();
  Object.assign(contents, { mainFrame: frame, isDestroyed: () => contentDestroyed, getURL: () => contents.mainFrame.url });
  const window = { webContents: contents, isDestroyed: () => false };
  const electron = {
    app: Object.assign(new EventEmitter(), {
      getGPUInfo: async () => assert.fail('Adapter labels cannot establish native hardware availability.'),
      getPath: () => profile,
    }),
    screen: new EventEmitter(),
    BrowserWindow: { getFocusedWindow: () => focused ? window : null },
    ipcMain: {
      handle(channel, handler) { assert.equal(handlers.has(channel), false); handlers.set(channel, handler); },
      removeHandler(channel) { handlers.delete(channel); },
    },
    sharedTexture: {}, MessageChannelMain: class {
      constructor() {
        const port = () => Object.assign(new EventEmitter(), {
          start() {}, postMessage() {}, close() { this.emit('close'); },
        });
        this.port1 = port(); this.port2 = port();
        ports.push(this);
      }
    },
  };
  class Probe {
    constructor(options) { this.options = options; this.closed = false; this.stopCalls = 0; probes.push(this); }
    async prepare(selected, signal) {
      signal.throwIfAborted();
      if (probeFailureBeforeSpawn) throw probeFailureBeforeSpawn;
      this.target = structuredClone(selected);
      this.child = platform === 'darwin' ? sharedMacChild
        : Object.assign(new EventEmitter(), { pid: 90000 + probes.indexOf(this) });
      if (gpu) await new Promise((resolve, reject) => {
        const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        void gpu.promise.then(() => { signal.removeEventListener('abort', abort); resolve(); });
      });
      signal.throwIfAborted();
      if (probeFailure) { this.failure = probeFailure; throw probeFailure; }
      this.prepared = true;
    }
    start() { assert.fail('Source admission cannot start capture or inject a game.'); }
    getCapabilities() {
      return this.prepared ? {
        encoderId: this.options.encoder, codec: encoderCodec(this.options.encoder), mode: encoderMode(this.options.encoder),
        adapterIndex: 0, adapterLuid: '00000000:00000001',
        vendorId: this.options.encoder === 'obs_nvenc_h264_tex' ? 0x10de : 0x1002, deviceId: 1,
        probe: encoder === 'obs_nvenc_h264_tex' ? 'nvenc-d3d11-session' : 'obs-amf-test',
        probeVerified, textureInput: encoderMode(this.options.encoder) === 'hardware', dynamicBitrate: true,
        hardwareSessionConfirmed: false, hardwareQualified: false,
      } : null;
    }
    async stop() {
      this.stopCalls++;
      if (probeStop) await probeStop.promise;
      if (!this.closed && probeRetires) {
        this.closed = true;
        const code = this.failure ? 1 : 0;
        if (platform === 'darwin') retiredMacProbes.add(this);
        else { this.child?.emit('exit', code, null); this.child?.emit('close', code, null); }
      }
      if (this.failure && probeStopReportsFailure) throw this.failure;
      return this.snapshot();
    }
    snapshot() { return { nativeClosed: true, forcedTermination: false }; }
  }
  class Endpoint {
    constructor(options) { this.options = options; this.ready = Promise.resolve(); this.closed = false; endpoints.push(this); }
    async setDemand(count, preview = false) {
      this.demand = count; this.previewDemand = preview;
      if (!count && !preview) await this.close();
    }
    async connectPeer() {}
    async closePeer() {}
    async receiveControl() {}
    async addRemoteProducer() {}
    async removeRemoteProducer() {}
    async setAudioPreferences(preferences) { this.preferences = preferences; }
    refreshSourceState() { this.paused = this.options.isSourcePaused?.() ?? false; return Promise.resolve(); }
    async diagnostics() {
      return { pipelineId: this.options.pipelineId,
        profile: shared.getScreenShareProfile(this.options.source.video, this.options.quality, this.options.source.codec),
        readErrors: 0, rtp: [], decoders: [] };
    }
    failureDiagnostics() { return [{ kind: 'engine', state: 'ready', decodedFrames: 0 }]; }
    async close() {
      if (this.closed) return;
      this.closed = true;
      this.options.onState({ type: 'closed' });
    }
    snapshot() { return { closed: this.closed, nativeClosed: this.closed }; }
  }
  const captureModule = {
    isPacketCaptureSupported: () => true,
    getWindowState: hwnd => {
      assert.equal(hwnd, 12345);
      return windowOpen ? { processId: target.expectedProcessId, processCreationTime100ns: creationTime,
        isIconic: windowPaused, isVisible: !windowPaused, isTopLevel: true } : null;
    },
    getMonitorState: id => { monitorReads++; return monitor && id === monitor.deviceId ? structuredClone(monitor) : null; },
    listWindows: () => windowProcessPath === null ? [] : [{ hwnd: target.hwnd, processId: target.expectedProcessId,
      processPath: windowProcessPath }],
    getWindowOcclusion: hwnd => {
      assert.equal(hwnd, 12345);
      if (windowOccluded instanceof Error) throw windowOccluded;
      return windowOpen && !windowPaused ? windowOccluded : null;
    },
    startWindowFrameProbe: hwnd => {
      assert.equal(hwnd, 12345);
      if (frameProbeMode instanceof Error) throw frameProbeMode;
      if (frameProbeMode === 'unavailable') return null;
      const id = nextFrameProbe++;
      frameProbes.set(id, { frames: 1 });
      return id;
    },
    getWindowFrameProbe: id => {
      const probe = frameProbes.get(id);
      if (!probe) return null;
      if (frameProbeMode === 'failed') return { state: 'failed', frames: probe.frames, error: 'modeled probe failure' };
      if (frameProbeMode === 'painting') probe.frames += 24;
      return { state: 'running', frames: probe.frames, error: null };
    },
    stopWindowFrameProbe: id => frameProbes.delete(id),
    getProcessAncestry: ids => {
      if (processSnapshotError) throw processSnapshotError;
      return ids.map(id => {
        const chain = [];
        for (let parent = processParents.get(id); parent !== undefined && !chain.includes(parent); parent = processParents.get(parent))
          chain.push(parent);
        return chain;
      });
    },
    createPacketCapture(selection, onEvent) {
      captures.push(selection);
      if (packetCapture) return packetCapture(selection, onEvent);
      assert.fail('IPC/source admission cannot itself capture audio.');
    },
  };
  const modeledFiles = {
    async mkdir(filename) { directories.push(filename); if (directory) await directory.promise; },
    async lstat() { return { isDirectory: () => true, isSymbolicLink: () => false }; },
    async realpath(filename) { return filename.startsWith(profile) ? physicalProfile + filename.slice(profile.length) : filename; },
    async readdir() { return []; },
    async rm(filename) {
      assert.match(path.basename(filename), /^monky-screen-capture-[a-f0-9]{32}$/);
      assert.ok(directories.includes(filename)); removedDirectories.push(filename);
    },
  };
  const fakeConsole = {
    debug() {},
    error: (...values) => errors.push(values), warn: (...values) => errors.push(values),
  };
  const screenShare = { ...runtime, NativeScreenEndpoint: Endpoint, CaptureBridge: Probe,
    createCaptureBridge: options => new Probe(options),
    assertMacCaptureBridgeClosed: probe => {
      assert.ok(retiredMacProbes.has(probe), 'The original macOS capture lease has not proved retirement.');
    },
    probeCaptureCapabilities: async (options, signal) => {
      signal.throwIfAborted();
      encodingProbes.push(options);
      if (encodingProbe) await encodingProbe(options, signal);
      else if (options.encoder !== encoder) throw Object.assign(new Error('Encoder is unsupported by this adapter.'),
        { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
      return { encoderId: options.encoder, codec: encoderCodec(options.encoder), mode: encoderMode(options.encoder),
        adapterIndex: 0, vendorId: options.encoder.startsWith('obs_nvenc_') ? 0x10de : 0x1002, deviceId: 1,
        encoderInitialized: true, sourceCaptured: false, hardwareQualified: false, hardwareSessionConfirmed: false };
    },
    loadRuntimeAsync: async () => ({ capture: { captureKinds: platform === 'darwin' ? ['window', 'monitor'] : ['window', 'monitor', 'game'],
      encoders: compiledEncoders, requiresHardwareProbe: true, hardwareQualified: false } }) };
  const { registerNativeScreenSharingIpc } = loadMain('nativeScreenSharing', {
    packages: { electron, '@monky/screen-share': screenShare, '@monky/screen-audio': captureModule, 'node:fs/promises': modeledFiles },
    local: {
      i18n: { mt: key => key },
      // The canonical capture root goes through the same modeled filesystem, on the real platform.
      canonicalDirectory: loadMain('canonicalDirectory', { packages: { 'node:fs/promises': modeledFiles } }),
    },
    globals: { console: fakeConsole, process: { platform, arch, pid: process.pid } },
  });
  const { IpcRegistry, windowContents } = loadMain('ipc/registry', { globals: { console: fakeConsole } });
  const registry = new IpcRegistry(electron.ipcMain, { main: () => windowContents(window), overlay: () => null });
  const service = registerNativeScreenSharingIpc(registry, { window, resolveSource: (id, kind) => {
    selections.push(id);
    if (kind === 'monitor') {
      assert.equal(id, monitorId);
      return structuredClone(platform === 'darwin' ? target : monitorTarget);
    }
    assert.match(id, /^window:/);
    return { ...target, kind };
  },
    logger: { write: entry => { logs.push(structuredClone(entry)); logger?.write(entry); } } });
  const event = () => ({ sender: contents, senderFrame: contents.mainFrame });
  const invoke = (input, caller = event()) => handlers.get(shared.NATIVE_SCREEN_IPC.invoke)(caller, input);
  const reply = input => handlers.get(shared.NATIVE_SCREEN_IPC.reply)(event(), input);
  contents.send = (channel, value) => {
    assert.equal(channel, shared.NATIVE_SCREEN_EVENT);
    sent.push(value);
    if ('requestId' in value) queueMicrotask(() => {
      const response = value.type === 'rpc' && value.method === shared.MessageType.SFU_GET_PRODUCERS
        ? { channelId: config.channelId, producers: [] } : null;
      void reply({ callId: value.callId, requestId: value.requestId, ok: true, value: response }).catch(error => errors.push([error]));
    });
  };
  const config = { callId: randomUUID(), sessionId: role, channelId: 'test-channel', mode: 'p2p', iceServers: [] };
  const command = value => invoke({ callId: config.callId, ...value });
  const source = { shareId: 'screen-one', instanceId: randomUUID(), video, audio: true };
  const join = () => invoke({ ...config, action: 'join' });
  const addSource = (shareId = source.shareId, changes = {}) => command({
    action: 'source-add', shareId, desktopSourceId: 'window:12345:0', video, audio: true, audioBitrateKbps: 128,
    encodingStrategy: changes.codec && changes.codec !== 'auto' || changes.encodingMode === 'software' ? 'manual' : 'automatic',
    ...changes,
  });
  const participants = () => command({ action: 'participants', participants: [
    { sessionId: 'publisher', nativeScreenShares: [source] }, { sessionId: 'viewer', nativeScreenShares: [] },
  ] });
  const watch = (presentationId = randomUUID()) => command({
    action: 'watch', publisherSessionId: 'publisher', shareId: source.shareId, quality: 'source', presentationId, audio,
  });
  const accepted = signal => command({ action: 'signal', signal: {
    ...signal, fromSessionId: 'publisher', targetSessionId: 'viewer',
    action: 'accepted', generation: 1, backend: 'native',
  } });
  t.after(async () => {
    probeRetires = true;
    gpu?.resolve(); directory?.resolve(); probeStop?.resolve();
    await service.dispose();
    assert.equal(handlers.size, 0);
    assert.equal(contents.listenerCount('did-start-navigation'), 0);
    assert.equal(contents.listenerCount('render-process-gone'), 0);
    assert.equal(contents.listenerCount('destroyed'), 0);
    assert.equal(electron.app.listenerCount('browser-window-focus'), 0);
    assert.equal(electron.app.listenerCount('browser-window-blur'), 0);
    for (const name of ['display-added', 'display-removed', 'display-metrics-changed'])
      assert.equal(electron.screen.listenerCount(name), 0, `Disposal must release the ${name} listener.`);
  });
  return { service, config, command, invoke, reply, source, join, addSource, participants, watch, accepted,
    frame, contents, event, endpoints, sent, errors, selections, captures, directories, probes, removedDirectories, captureModule, logs, ports, encodingProbes,
    // Windows reports topology and bounds changes; Electron forwards them as screen events.
    replaceMonitor: value => { monitor = value; electron.screen.emit('display-metrics-changed'); },
    monitorReads: () => monitorReads,
    allowProbeRetirement: () => { probeRetires = true; },
    setProbeFailure: value => { probeFailure = value; },
    replaceTarget: value => { target = value; },
    setProcessParent: (child, parent) => { processParents.set(child, parent); },
    failProcessSnapshot: error => { processSnapshotError = error; },
    closeWindow: () => { windowOpen = false; },
    pauseWindow: value => { windowPaused = value; },
    setWindowProcessPath: value => { windowProcessPath = value; },
    setWindowOccluded: value => { windowOccluded = value; },
    setFrameProbeMode: value => { frameProbeMode = value; },
    frameProbes, startedFrameProbes: () => nextFrameProbe - 1,
    replaceWindowProcess: () => { creationTime = '987654321'; },
    focus: async value => {
      focused = value;
      electron.app.emit(value ? 'browser-window-focus' : 'browser-window-blur');
      await tick(); await tick();
    },
    destroyFrame: () => { frameDestroyed = true; contentDestroyed = true; contents.emit('render-process-gone'); },
  };
}

const LOG_OWNER = { nickname: 'Ana Souza', publicKey: '302a300506032b6570032100' + 'ab'.repeat(29) + 'c0ffee' };
const LOG_SOURCE = { version: '9.8.7', system: 'win32 x64 10.0.26100' };

function persistentLogger(t, { saveDialog } = {}) {
  const directory = path.join(__dirname, `native-log-test-${randomUUID()}`);
  fs.mkdirSync(directory);
  const exportPath = path.join(directory, 'export.jsonl');
  const filename = path.resolve(__dirname, '..', 'src', 'main', 'clientLogger.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const dialogResult = { canceled: false, filePath: exportPath };
  const loadLogger = vm.runInThisContext(`(function(exports, require, module) { ${code}\n})`, { filename });
  loadLogger(module.exports, name => name === 'electron' ? {
    app: { getPath: () => directory }, dialog: { showSaveDialog: async () => {
      if (saveDialog) await saveDialog();
      return dialogResult;
    } },
  } : require(name), module);
  const logger = new module.exports.ClientLogger(LOG_SOURCE);
  t.after(async () => {
    const stream = logger.writeStream;
    logger.shutdown();
    if (stream) await finished(stream);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { logger, directory, exportPath, dialogResult };
}

test('a coded native failure rejects the renderer with its codes after a marker, and Main still logs the cause', async t => {
  const native = Object.assign(new Error('Unsafe absolute path'), { code: 'ERR_SCREEN_CAPTURE_PATH' });
  const f = fixture(t, { probeFailure: new AggregateError([native, new Error('cleanup')], 'Selected capture probe failed') });
  await f.join();
  const rejection = await f.addSource().then(() => assert.fail('The admission must fail'), error => error);
  // Electron rejects ipcRenderer.invoke with `Error invoking remote method '<channel>': ${error}` and nothing else.
  const crossed = new Error(`Error invoking remote method '${shared.NATIVE_SCREEN_IPC.invoke}': ${rejection}`);
  assert.deepEqual(shared.decodeScreenShareFailure(crossed.message), { codes: ['ERR_SCREEN_CAPTURE_PATH'] });
  assert.equal(shared.screenShareFailureCategory(shared.decodeScreenShareFailure(crossed.message).codes), 'files');
  assert.match(crossed.message, /Unsafe absolute path/, 'The console keeps the technical message.');
  const failure = f.logs.find(entry => entry.message === 'Native screen source-admission failed');
  assert.deepEqual(failure.data.nativeCodes, ['ERR_SCREEN_CAPTURE_PATH']);
  // A failure without a code or a notice crosses unchanged.
  const plain = await f.invoke({ action: 'leave', callId: 'not-a-uuid' }).then(() => assert.fail('Invalid command'), error => error);
  assert.equal(shared.decodeScreenShareFailure(String(plain)), null);
});

test('native IPC rejects other WebContents, subframes, unknown payload fields and renderer-supplied HWNDs', async t => {
  const f = fixture(t);
  // Electron turns the registry's refusal into a rejected invoke.
  await assert.rejects(async () => f.invoke({ action: 'capabilities' }, { ...f.event(), sender: {} }), /only answers the main window/);
  await assert.rejects(async () => f.invoke({ action: 'capabilities' }, { ...f.event(), senderFrame: {} }), /only answers the main window/);
  await f.join();
  await assert.rejects(f.addSource('bad-window', { target: { hwnd: 1, expectedProcessId: 2 } }));
  await assert.rejects(f.addSource('monitor', { desktopSourceId: 'screen:0:0' }));
  for (const preserveAspectRatio of [null, 0, 'true', {}])
    await assert.rejects(f.addSource('bad-scaling', { preserveAspectRatio }));
  assert.equal(f.endpoints.length, 0);
  assert.equal(f.selections.length, 0);
});

test('failed preflight before source creation persists only selected diagnostics and exports immediately', async t => {
  const { logger, exportPath } = persistentLogger(t);
  logger.setConfig({ enabled: true });
  const secret = 'TURN-password-private-source-title-SDP';
  const native = Object.assign(new Error(secret), { code: 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE' });
  const f = fixture(t, { logger, probeFailureBeforeSpawn: new AggregateError([native], secret) });
  f.config.iceServers = [{ urls: ['turn:private.example'], username: secret, credential: secret }];
  await f.join();
  await assert.rejects(f.addSource(secret, { captureKind: 'game' }), /TURN-password/);
  assert.equal(f.sent.some(event => event.type === 'error'), false, 'Admission failed before a source event exists.');
  assert.equal(f.endpoints.length, 0);
  const failure = f.logs.find(entry => entry.message === 'Native screen source-admission failed');
  assert.equal(failure.data.stage, 'preflight');
  assert.equal(failure.data.captureKind, 'game');
  assert.deepEqual(failure.data.video, video);
  assert.deepEqual(failure.data.nativeCodes, ['ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE']);
  assert.equal(f.logs.filter(entry => entry.level === 'ERROR').length, 1, 'The IPC wrapper must not duplicate the same error.');
  await assert.rejects(f.invoke({ action: 'join', password: secret, iceServers: secret }));
  await f.command({ action: 'leave' });
  const exported = await logger.exportLogs(LOG_OWNER);
  assert.equal(exported.success, true);
  const text = fs.readFileSync(exportPath, 'utf8');
  assert.match(text, /SCREEN_SHARE/);
  assert.match(text, /ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE/);
  assert.match(text, /call-retirement-result/);
  assert.doesNotMatch(text, /TURN-password|private\.example|password|stack|desktopSourceId/);
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
});

test('disabled persistent logging writes no lifecycle events and does not replay them when reenabled', async t => {
  const { logger, directory, exportPath } = persistentLogger(t);
  const initial = logger.writeStream;
  logger.setConfig({ enabled: false });
  if (initial) await finished(initial);
  const f = fixture(t, { logger });
  await f.join(); await f.addSource(); await f.command({ action: 'leave' });
  await f.join();
  f.setProbeFailure(new AggregateError([
    Object.assign(new Error(nvencProbeDiagnostic), { code: 'ERR_SCREEN_CAPTURE_NVENC_UNAVAILABLE' }),
    Object.assign(new Error(h264ColorDiagnostic), { code: 'ERR_RTC_ENCODED_COLOR' }),
  ], 'private credential'));
  await assert.rejects(f.addSource('disabled-native-diagnostics'));
  await f.command({ action: 'leave' });
  const logsDirectory = path.join(directory, 'client-logs');
  const content = () => fs.readdirSync(logsDirectory).filter(name => name.endsWith('.jsonl'))
    .map(name => fs.readFileSync(path.join(logsDirectory, name), 'utf8')).join('');
  assert.equal(content(), '');
  logger.setConfig({ enabled: true });
  await f.join();
  await f.command({ action: 'leave' });
  assert.equal((await logger.exportLogs(LOG_OWNER)).success, true);
  const text = fs.readFileSync(exportPath, 'utf8');
  assert.match(text, /call-joined/);
  assert.doesNotMatch(text, /source-admission|source-admitted|preflight|nativeDiagnostics|nvEnc|h264-color/);
});

test('nested NVENC and H264 failures export exact allowlisted native measurements without message content', async t => {
  const { logger, exportPath } = persistentLogger(t);
  logger.setConfig({ enabled: true });
  const secret = 'PRIVATE_CREDENTIAL_SDP_PATH';
  const nvenc = Object.assign(new Error(`${nvencProbeDiagnostic}; password=${secret}; C:\\${secret}`),
    { code: 'ERR_SCREEN_CAPTURE_NVENC_UNAVAILABLE' });
  const color = Object.assign(new Error(`${h264ColorDiagnostic}; credential=${secret}`),
    { code: 'ERR_RTC_ENCODED_COLOR' });
  const error = new Error(secret, { cause: new AggregateError([nvenc, new Error(secret, { cause: color })], secret) });
  const f = fixture(t, { logger, probeFailure: error });
  await f.join();
  await assert.rejects(f.addSource(), /PRIVATE_CREDENTIAL/);
  const failure = f.logs.find(entry => entry.message === 'Native screen source-admission failed');
  assert.deepEqual(failure.data.nativeCodes, ['ERR_SCREEN_CAPTURE_NVENC_UNAVAILABLE', 'ERR_RTC_ENCODED_COLOR']);
  const diagnostics = failure.data.nativeDiagnostics;
  assert.deepEqual(diagnostics.find(value => value.operation === 'nvEncGetEncodeCaps'), {
    kind: 'nvenc-operation', operation: 'nvEncGetEncodeCaps', status: 8, value: -1, required: 1920,
    capsVersion: 1073807361, capability: 'NV_ENC_CAPS_WIDTH_MAX', capabilityId: 16,
  });
  assert.deepEqual(diagnostics.find(value => value.kind === 'nvenc-api'), { kind: 'nvenc-api', major: 12, minor: 2 });
  for (const [operation, count] of [
    ['nvEncGetEncodeGUIDCount', 2], ['nvEncGetEncodeProfileGUIDCount', 3], ['nvEncGetInputFormatCount', 4],
  ]) assert.deepEqual(diagnostics.find(value => value.operation === operation),
    { kind: 'nvenc-operation', operation, status: 0, count });
  for (const [operation, returned, flag] of [
    ['nvEncGetEncodeGUIDs', 2, 'H264'], ['nvEncGetEncodeProfileGUIDs', 3, 'Main'], ['nvEncGetInputFormats', 4, 'NV12'],
  ]) assert.deepEqual(diagnostics.find(value => value.operation === operation),
    { kind: 'nvenc-operation', operation, status: 0, returned, [flag]: true });
  assert.deepEqual(diagnostics.find(value => value.kind === 'nvenc-capability'),
    { kind: 'nvenc-capability', capability: 'NV_ENC_CAPS_SUPPORT_DYN_BITRATE_CHANGE', value: 1 });
  assert.deepEqual(diagnostics.find(value => value.operation === 'nvEncDestroyEncoder'),
    { kind: 'nvenc-operation', operation: 'nvEncDestroyEncoder', status: 20, retirementConfirmed: false });
  assert.deepEqual(diagnostics.find(value => value.kind === 'h264-color'),
    { kind: 'h264-color', fullRange: true, primaries: 6, transfer: 6, matrix: 6 });
  await f.command({ action: 'leave' });
  assert.equal((await logger.exportLogs(LOG_OWNER)).success, true);
  const text = fs.readFileSync(exportPath, 'utf8');
  const exported = text.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
    .find(entry => entry.message === 'Native screen source-admission failed');
  assert.deepEqual(exported.data.nativeDiagnostics, diagnostics);
  assert.doesNotMatch(text, /PRIVATE_CREDENTIAL|password|credential|NV_ENC_ERR_INVALID_PARAM|External H264/);
});

test('native diagnostics ignore hostile identifiers and malformed numbers while keeping safe classifications', async t => {
  const f = fixture(t);
  await f.join();
  for (const [index, message] of [
    'NVENC PRIVATE_PASSWORD status=8 value=123; PRIVATE_CAPABILITY=8; api=private.credential',
    'External H264 must retain the admitted BT.709 limited-range mode: fullRange=0, primaries=999, transfer=6, matrix=6',
    'PRIVATE_PASSWORD SDP v=0 ice-pwd=private',
  ].entries()) {
    f.setProbeFailure(new Error(message));
    await assert.rejects(f.addSource(`unknown-diagnostic-${index}`));
    const failure = f.logs.findLast(entry => entry.message === 'Native screen source-admission failed');
    assert.equal(failure.data.error, 'operation-failed');
    assert.equal(failure.data.nativeDiagnostics, undefined);
  }
  f.setProbeFailure(new Error('NVENC nvEncGetEncodeCaps PRIVATE_CAPABILITY(16) status=8(PRIVATE_PASSWORD)'
    + ' value=999999999999999 required=12PRIVATE_PASSWORD capsVersion=4294967296; api=12.2'));
  await assert.rejects(f.addSource('hostile-fields'));
  assert.deepEqual(f.logs.findLast(entry => entry.message === 'Native screen source-admission failed').data.nativeDiagnostics, [
    { kind: 'nvenc-operation', operation: 'nvEncGetEncodeCaps', status: 8 },
    { kind: 'nvenc-api', major: 12, minor: 2 },
  ]);
  f.setProbeFailure(new Error(h264ColorDiagnostic.replace('fullRange=1', 'fullRange=absent').replace('primaries=6', 'primaries=absent')));
  await assert.rejects(f.addSource('absent-color'));
  assert.deepEqual(f.logs.findLast(entry => entry.message === 'Native screen source-admission failed').data.nativeDiagnostics, [
    { kind: 'h264-color', fullRange: null, primaries: null, transfer: 6, matrix: 6 },
  ]);
  assert.doesNotMatch(JSON.stringify(f.logs), /PRIVATE_|ice-pwd|private\.credential|999999999999999/);
});

test('export keeps logging active while Save As is open and flushes those events into the saved file', async t => {
  const opened = deferred(), closeDialog = deferred();
  const { logger, exportPath } = persistentLogger(t, { saveDialog: () => {
    opened.resolve();
    return closeDialog.promise;
  } });
  logger.setConfig({ enabled: true });
  const f = fixture(t, { logger });
  await f.join();
  const stream = logger.writeStream;
  const exporting = logger.exportLogs(LOG_OWNER);
  await opened.promise;
  try {
    assert.equal(logger.writeStream, stream);
    assert.equal(stream.writableEnded, false);
    await f.addSource('during-save-dialog');
    await f.command({ action: 'leave' });
  } finally { closeDialog.resolve(); }
  assert.equal((await exporting).success, true);
  const text = fs.readFileSync(exportPath, 'utf8');
  assert.match(text, /source-admitted/);
  assert.match(text, /call-retirement-result/);
  assert.equal(logger.writeStream, stream);
});

test('persistent screen logs use existing rotation and report export write failures', async t => {
  const { logger, directory, exportPath, dialogResult } = persistentLogger(t);
  const oldPath = path.join(directory, 'client-logs', 'session-old.jsonl');
  fs.writeFileSync(oldPath, 'old'.repeat(200));
  logger.setConfig({ enabled: true, maxSizeBytes: 100 });
  assert.equal(fs.existsSync(oldPath), false);
  const f = fixture(t, { logger });
  await f.join(); await f.command({ action: 'leave' });
  dialogResult.filePath = path.join(directory, 'missing-directory', 'export.jsonl');
  assert.equal((await logger.exportLogs(LOG_OWNER)).success, false, 'An asynchronous output error is not a successful export.');
  dialogResult.filePath = exportPath;
  assert.equal((await logger.exportLogs(LOG_OWNER)).success, true);
  assert.match(fs.readFileSync(exportPath, 'utf8'), /call-retirement-result/);
});

test('logs sent to a channel keep the newest whole lines that fit the server file limit', async t => {
  const { logger, directory } = persistentLogger(t);
  const oldPath = path.join(directory, 'client-logs', 'session-old.jsonl');
  fs.writeFileSync(oldPath, '{"old":1}\n{"old":2}\n');
  fs.utimesSync(oldPath, new Date(1_000), new Date(1_000));
  logger.setConfig({ enabled: true });
  logger.write({ timestamp: '2026-01-01T00:00:00.000Z', level: 'INFO', category: 'APP', message: 'newest entry' });

  const whole = await logger.bundleLogs(1024 * 1024, LOG_OWNER);
  assert.equal(whole.success, true);
  assert.equal(whole.truncated, false);
  assert.match(whole.fileName, /^monky-logs-Ana-Souza-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.txt$/, 'The file is named after its owner.');
  assert.match(whole.content, /^Monky client logs\nUser: Ana Souza \(public key …abababc0ffee\)\nApp: v9\.8\.7 · win32 x64 10\.0\.26100\nExported: .+\n/,
    'The file opens with whose logs these are and which app wrote them.');
  const top = whole.content.slice(0, whole.content.indexOf('\n--- session-'));
  assert.match(whole.content.slice(top.length), /^\n--- session-old\.jsonl \(0\.0 KB\) ---\n\{"old":1\}\n\{"old":2\}\n\n--- session-.+newest entry/s,
    'Sessions keep the exported layout, oldest first.');
  const current = whole.content.slice(whole.content.indexOf('\n--- session-', top.length + 1));
  const oldHeader = whole.content.slice(top.length, whole.content.indexOf('{"old":1}'));
  const fixed = Buffer.byteLength(top);

  const partial = await logger.bundleLogs(fixed + Buffer.byteLength(current) + Buffer.byteLength(oldHeader) + 11, LOG_OWNER);
  assert.equal(partial.truncated, true);
  assert.equal(partial.content.slice(top.length), `${oldHeader}{"old":2}\n${current}`, 'The oldest line goes first, and no line is cut.');

  const newestOnly = await logger.bundleLogs(fixed + Buffer.byteLength(current) + 5, LOG_OWNER);
  assert.equal(newestOnly.truncated, true);
  assert.ok(newestOnly.content.startsWith(top.slice(0, top.indexOf('Exported:'))), 'The owner is never cut with the oldest entries.');
  assert.equal(newestOnly.content.slice(top.length), current, 'A session whose header does not fit is left out whole.');
  assert.ok(Buffer.byteLength(newestOnly.content) <= fixed + Buffer.byteLength(current) + 5);
});

test('publisher diagnostics correlate profiles, demand, fallback and teardown without per-frame or polling logs', async t => {
  const f = fixture(t);
  await f.join(); await f.participants();
  const { source } = await f.addSource('game-diagnostics', { captureKind: 'game' });
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0];
  endpoint.options.onState({ type: 'capture', state: 'starting' });
  endpoint.options.onState({ type: 'capture', state: 'running' });
  endpoint.options.onState({ type: 'capture-fallback' });
  endpoint.options.onState({ type: 'capture-fallback' });
  endpoint.options.onState({ type: 'capture-mode', capture: { mode: 'normal', ready: true } });
  const before = f.logs.length;
  for (let index = 0; index < 100; index++) {
    endpoint.options.onState({ type: 'capture', state: 'running' });
    endpoint.options.onState({ type: 'frame' });
    endpoint.options.onPreview({ data: new Uint8Array([1]), timestampUs: index, keyframe: true });
    await f.command({ action: 'stats' });
    await f.command({ action: 'diagnostics', publisherSessionId: f.config.sessionId, shareId: source.shareId,
      sourceInstanceId: source.instanceId });
  }
  assert.equal(f.logs.length, before);
  const signal = { fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID() };
  await f.command({ action: 'signal', signal: { ...signal, action: 'watch', quality: '480p30', backend: 'native' } });
  const pipelines = f.logs.filter(entry => entry.message === 'Native screen pipeline-create');
  assert.equal(pipelines.length, 2);
  assert.deepEqual(pipelines.map(entry => entry.data.quality), ['source', '480p30']);
  assert.deepEqual(pipelines[1].data.video, shared.getScreenShareProfile(video, '480p30'));
  assert.equal(pipelines[1].data.captureKind, 'window');
  assert.notEqual(pipelines[0].data.pipeline, pipelines[1].data.pipeline);
  assert.equal(pipelines[0].data.source, pipelines[1].data.source);
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen capture-fallback').length, 1);
  await f.focus(false);
  assert.ok(f.logs.some(entry => entry.message === 'Native screen preview-state' && entry.data.state === 'paused'));
  await f.command({ action: 'signal', signal: { ...signal, action: 'stop' } });
  assert.deepEqual(f.logs.filter(entry => entry.message === 'Native screen viewer-demand').map(entry => entry.data.action),
    ['watch', 'stop']);
  await f.command({ action: 'leave' });
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen pipeline-state' && entry.data.type === 'closed').length, 2);
  assert.ok(f.logs.some(entry => entry.message === 'Native screen source-retirement-result' && !entry.data.retained));
  assert.ok(f.logs.some(entry => entry.message === 'Native screen call-retirement-result' && !entry.data.retained));
});

test('receiver lifecycle records watch, playing and unwatch once without logging frames or peer payloads', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants();
  const watched = await f.watch();
  await f.accepted(f.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0];
  const peer = { remoteSessionId: 'private-peer', status: 'open', nativeState: { connectionState: 'connected',
    sdp: 'secret-sdp' }, error: { message: 'secret-password' }, credential: 'secret-credential' };
  endpoint.options.onState({ type: 'peer', state: peer });
  for (let index = 0; index < 100; index++) {
    endpoint.options.onState({ type: 'peer', state: peer });
    endpoint.options.onState({ type: 'frame' });
  }
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen pipeline-state' && entry.data.type === 'peer').length, 1);
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen subscription-state' && entry.data.state === 'playing').length, 1);
  await f.command({ action: 'stop', publisherSessionId: 'publisher', shareId: f.source.shareId,
    presentationId: watched.presentationId });
  assert.ok(f.logs.some(entry => entry.message === 'Native screen unwatch-requested'));
  assert.ok(f.logs.some(entry => entry.message === 'Native screen subscription-retirement-result' && entry.data.closed));
  assert.doesNotMatch(JSON.stringify(f.logs), /secret-|private-peer|sdp|credential/);
});

test('first receiver failure persists cached health once without stopping recovery or masking its cause', async t => {
  for (const failedRead of [false, true]) {
    const f = fixture(t, { role: 'viewer' });
    await f.join(); await f.participants();
    await f.watch();
    await f.accepted(f.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
    const endpoint = f.endpoints[0];
    let reads = 0;
    endpoint.failureDiagnostics = () => {
      reads++;
      if (failedRead) throw new Error('secret-native-read-failure');
      return [{ kind: 'decoder-operation', operation: 'core-create', inProgress: 1 }];
    };
    for (let index = 0; index < 100; index++)
      endpoint.options.onDiagnostic(Object.assign(new Error('secret-native-backpressure'),
        { code: 'ERR_RTC_DECODER_BACKPRESSURE' }));
    assert.equal(reads, 1);
    assert.equal(endpoint.closed, false);
    assert.equal(f.logs.filter(entry => entry.message === 'Native screen receive-health').length, failedRead ? 0 : 1);
    assert.equal(f.logs.filter(entry => entry.message === 'Native screen receive-health-read failed').length, failedRead ? 1 : 0);
    assert.ok(f.logs.some(entry => entry.message === 'Native screen receive-diagnostic failed'
      && entry.data.nativeCodes.includes('ERR_RTC_DECODER_BACKPRESSURE')));
    assert.doesNotMatch(JSON.stringify(f.logs), /secret-/);
    await f.command({ action: 'leave' });
  }
});

test('a later terminal receiver failure gets a fresh cached observation after an earlier diagnostic', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants();
  await f.watch();
  await f.accepted(f.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0];
  let reads = 0;
  endpoint.failureDiagnostics = () => [{ kind: 'decoder-operation', operation: 'mft-process-output', calls: ++reads }];
  const warning = Object.assign(new Error('Temporary backpressure'), { code: 'ERR_RTC_DECODER_BACKPRESSURE' });
  for (let index = 0; index < 100; index++) endpoint.options.onDiagnostic(warning);
  const terminal = Object.assign(new Error('The native process exited'), { code: 'ERR_RTC_HOST_EXIT', hostExited: true });
  endpoint.options.onError(terminal);
  endpoint.options.onError(terminal);
  assert.equal(reads, 2);
  const health = f.logs.filter(entry => entry.message === 'Native screen receive-health');
  assert.deepEqual(health.map(entry => entry.data.trigger), ['diagnostic', 'terminal']);
  assert.equal(health[1].data.observations[0].calls, 2);
  await f.command({ action: 'leave' });
});

test('RTC host exits retain bounded OS status without exporting native messages or arbitrary fields', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants();
  await f.watch();
  await f.accepted(f.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0];
  for (const [exitCode, signal, expectedCode, expectedSignal] of [
    [3221225477, null, 3221225477, null],
    [-1073741819, null, -1073741819, null],
    [null, 'SIGSEGV', null, 'SIGSEGV'],
    [4294967296, 'secret-signal', null, null],
    ['secret-exit-code', 'secret-signal', null, null],
  ]) {
    endpoint.options.onDiagnostic(Object.assign(new Error('secret-native-fault-message'), {
      code: 'ERR_RTC_HOST_EXIT', hostExited: true, exitCode, signal, sourceTitle: 'secret-title',
      path: 'secret-path', detail: 'secret-driver-detail',
    }));
    const entry = f.logs.findLast(value => value.message === 'Native screen receive-diagnostic failed');
    assert.deepEqual(entry.data.nativeDiagnostics, [{
      kind: 'rtc-host-exit', hostExited: true, exitCode: expectedCode,
      exitCodeHex: expectedCode === null ? null : '0xc0000005', signal: expectedSignal,
    }]);
  }
  endpoint.options.onDiagnostic(Object.assign(new Error('secret-not-yet-exited'), {
    code: 'ERR_RTC_HOST_EXIT', hostExited: false, exitCode: 3221225477,
  }));
  assert.equal(f.logs.findLast(value => value.message === 'Native screen receive-diagnostic failed')
    .data.nativeDiagnostics, undefined);
  assert.doesNotMatch(JSON.stringify(f.logs), /secret-/);
  await f.command({ action: 'leave' });
});

test('macOS capture diagnostics retain the numeric native status without leaking source or native text', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants(); await f.watch();
  await f.accepted(f.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0];
  for (const nativeStatus of [-3821, -3808, 0]) {
    endpoint.options.onDiagnostic(Object.assign(new Error('secret-native-message'), {
      code: 'ERR_MAC_CAPTURE_STOPPED', nativeStatus, sourceTitle: 'secret-title', path: 'secret-path',
    }));
    assert.deepEqual(f.logs.findLast(entry => entry.message === 'Native screen receive-diagnostic failed')
      .data.nativeDiagnostics, [{ kind: 'mac-native-status', code: 'ERR_MAC_CAPTURE_STOPPED', nativeStatus }]);
  }
  for (const nativeStatus of ['secret-status', NaN, Infinity, 2147483648, -2147483649, .5]) {
    endpoint.options.onDiagnostic(Object.assign(new Error('secret-native-message'), {
      code: 'ERR_MAC_CAPTURE_STOPPED', nativeStatus,
    }));
    assert.equal(f.logs.findLast(entry => entry.message === 'Native screen receive-diagnostic failed')
      .data.nativeDiagnostics, undefined);
  }
  assert.doesNotMatch(JSON.stringify(f.logs), /secret-/);
  await f.command({ action: 'leave' });
});

test('asynchronous capture and preview failures persist bounded diagnostics without changing source ownership', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0];
  for (let index = 0; index < 100; index++)
    endpoint.options.onDiagnostic(Object.assign(new Error(`secret-${index}`), { code: 'ERR_SCREEN_CAPTURE_TEST' }));
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen capture-diagnostic failed').length, 1);
  f.ports[0].port1.emit('message', { data: { password: 'secret-preview' } });
  await tick();
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen preview failed').length, 1);
  assert.ok(f.logs.some(entry => entry.message === 'Native screen preview-state' && entry.data.state === 'unavailable'));
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(f.sent.some(event => event.type === 'error'), false);
  assert.doesNotMatch(JSON.stringify(f.logs), /secret-|password/);
  assert.equal(f.ports[0].port1.listenerCount('message'), 0);
  assert.equal(endpoint.closed, true);
});

test('capture failures log the OBS reason, native stage and hook steps the capture host left, without its text', async t => {
  const { attachCaptureEvidence } = require('../native/screen-share/runtime/captureFailureEvidence.cjs');
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource('game', { captureKind: 'game' });
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0];
  const obs = text => `[game-capture: 'secret-source-name'] ${text}`;
  const trace = (stage, phase, elapsedMs, failure = null) => JSON.stringify({ schemaVersion: 1,
    kind: 'screen-capture-stage', runId: 'b'.repeat(32), helperProcessId: 7, qpc: '1', qpcFrequency: '10000000',
    stage, boundary: 'returned', phase, elapsedMs, phaseLimitMs: phase === 'preparing' ? 15000 : 10000, failure });
  const fatal = obs('inject process failed: -1');
  const stderr = [trace('prepare.prepared-envelope', 'preparing', 812), trace('start.source', 'starting', 1702),
    obs(String.raw`attempting to hook process: C:\secret-path\secret-game.exe`), obs('using helper (compatibility hook)'),
    fatal, trace('retire.begin', 'stopping', 4711,
      { code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', message: fatal, stage: 'start.source' })].join('\n');
  const logged = () => f.logs.findLast(entry => entry.message === 'Native screen capture-diagnostic failed');

  endpoint.options.onDiagnostic(attachCaptureEvidence(Object.assign(new Error(fatal),
    { code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION' }), () => stderr));
  assert.deepEqual(logged().data.nativeCodes, ['ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION']);
  assert.deepEqual(logged().data.nativeDiagnostics, [
    { kind: 'capture-failure', code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', reason: 'game-inject-helper-failed',
      obsModule: 'game-capture', stage: 'start.source', boundary: 'returned', phase: 'starting', elapsedMs: 1702,
      phaseLimitMs: 10000, failureCode: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION', failureStage: 'start.source',
      failureReason: 'game-inject-helper-failed', failureElapsedMs: 4711, exitCode: null, exitSignal: null },
    { kind: 'capture-obs-event', reason: 'game-hook-attempt', count: 1 },
    { kind: 'capture-obs-event', reason: 'game-inject-helper-compatibility', count: 1 },
    { kind: 'capture-obs-event', reason: 'game-inject-helper-failed', status: -1, count: 1 },
  ]);

  endpoint.options.onDiagnostic(attachCaptureEvidence(new Error('OBS host preparation timed out.'),
    () => [trace('admission', 'preparing', 2), trace('prepare.win-capture.obs-init-module', 'preparing', 240)].join('\n')));
  const [timeout] = logged().data.nativeDiagnostics;
  assert.equal(timeout.reason, 'preparation-timeout');
  assert.equal(timeout.stage, 'prepare.win-capture.obs-init-module');
  assert.equal(timeout.phase, 'preparing');
  assert.equal(timeout.elapsedMs, 240);

  // Neither unknown native text nor a forged, untyped evidence property reaches the log.
  endpoint.options.onDiagnostic(attachCaptureEvidence(Object.assign(new Error('secret window title at C:\\secret-path'),
    { code: 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION' }), () => obs('secret-free-text')));
  assert.equal(logged().data.nativeDiagnostics[0].reason, 'unrecognized');
  endpoint.options.onDiagnostic(Object.assign(new Error('forged'), { captureEvidence: {
    kind: 'capture-failure', code: 'secret-code', reason: 'secret-reason', stage: 'secret-stage', obsModule: 'secret-module',
    obsEvents: [{ reason: 'game-hook-attempt', count: 1, operation: 'secret-operation', path: 'secret-path' }],
  } }));
  assert.deepEqual(logged().data.nativeDiagnostics.slice(-1), [{ kind: 'capture-obs-event', reason: 'game-hook-attempt', count: 1 }]);
  assert.equal(logged().data.nativeDiagnostics[0].reason, 'unrecognized');
  assert.doesNotMatch(JSON.stringify(f.logs), /secret-/);
});

test('a failed diagnostic sink cannot bypass native ownership guards or prevent teardown', async t => {
  const f = fixture(t, { logger: { write() { throw new Error('modeled disk failure'); } } });
  await f.join();
  const { source } = await f.addSource();
  await assert.rejects(f.addSource(), /already exists/);
  await f.command({ action: 'source-remove', shareId: source.shareId });
  await f.command({ action: 'leave' });
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
  assert.equal((await f.command({ action: 'leave' })).kind, 'ok');
  assert.equal(f.errors.filter(values => values[0] === '[NativeScreen] Persistent diagnostic sink failed; media ownership is unchanged.').length, 1);
  assert.equal(f.errors.some(values => values.some(value => value instanceof Error && value.message === 'modeled disk failure')), false);
});

test('unsupported native platforms report browser-only capabilities without touching GPU or capture', async t => {
  const f = fixture(t, { platform: 'linux' });
  const result = await f.invoke({ action: 'capabilities' });
  assert.deepEqual(result, { kind: 'capabilities', capabilities: {
    capture: false, captureAudio: false, receive: false, backend: null, reason: 'platform',
  } });
  assert.equal(f.selections.length + f.captures.length + f.endpoints.length, 0);
});

test('static implemented capture kinds permit explicit preparation but are not hardware availability', async t => {
  const f = fixture(t);
  const { capabilities } = await f.invoke({ action: 'capabilities' });
  assert.deepEqual(capabilities, { capture: false, captureAudio: true, receive: true,
    requiresSelectionProbe: true, captureKinds: ['window', 'monitor', 'game'], backend: null, reason: null });
  assert.equal(f.probes.length + f.captures.length + f.endpoints.length, 0);
});

for (const arch of ['arm64', 'x64']) {
  test(`macOS ${arch} exposes native reception and window/monitor preparation without touching devices`, async t => {
    const f = fixture(t, { platform: 'darwin', arch, encoder: 'apple_vt_h264' });
    const { capabilities } = await f.invoke({ action: 'capabilities' });
    assert.equal(capabilities.receive, true);
    assert.equal(capabilities.captureAudio, true);
    assert.equal(capabilities.capture, false);
    assert.equal(capabilities.requiresSelectionProbe, true);
    assert.deepEqual(capabilities.captureKinds, ['window', 'monitor']);
    assert.equal(f.probes.length + f.captures.length + f.endpoints.length, 0);
  });
}
for (const mode of ['p2p', 'sfu']) {
  test(`macOS ${mode}: native AV1 admission preserves software selection and reports the libaom backend`, async t => {
    const f = fixture(t, { platform: 'darwin', arch: 'arm64', encoder: 'monky_aom_av1',
      compiledEncoders: ['apple_vt_h264', 'apple_vt_h264_software', 'monky_aom_av1'] });
    f.config.mode = mode;
    f.replaceTarget({ platform: 'darwin', kind: 'window', windowId: 12345,
      expectedProcessId: 56789, expectedProcessStartTimeUs: '123456789' });
    await f.join();
    const result = await f.addSource('mac-av1', { codec: 'av1', encodingMode: 'software', audio: false });
    assert.equal(result.source.codec, 'av1');
    assert.equal(f.probes[0].options.encoder, 'monky_aom_av1');
    assert.equal(f.endpoints.length + f.captures.length, 0);
    assert.equal((await f.invoke({ action: 'capabilities' })).capabilities.backend, 'libaom-software');
    await f.command({ action: 'source-remove', shareId: 'mac-av1' });
    assert.ok(f.probes.every(probe => probe.closed));
  });
  for (const captureKind of ['window', 'game']) {
    test(`${mode}/${captureKind}: own-window audio is rejected before probing and does not poison the next share`, async t => {
      const f = fixture(t);
      f.config.mode = mode;
      await f.join();
      const target = { kind: captureKind, hwnd: 12345, expectedProcessId: process.pid,
        expectedProcessCreationTime100ns: '123456789' };
      f.replaceTarget(target);
      await assert.rejects(f.addSource('own', { captureKind }), error => {
        // Only the message crosses Electron's invoke: Main's localized notice travels after the marker.
        assert.deepEqual(shared.decodeScreenShareFailure(String(error)),
          { codes: ['ERR_AUDIO_TARGET'], notice: 'screenShare.ownWindowAudioUnavailable' });
        assert.equal(error.cause.code, 'ERR_AUDIO_TARGET');
        return true;
      });
      assert.equal(f.probes.length, 0);
      assert.equal(f.endpoints.length, 0);
      assert.equal(f.captures.length, 0);
      const silent = await f.addSource('own', { captureKind, audio: false });
      assert.equal(silent.source.audio, false);
      await f.command({ action: 'source-remove', shareId: 'own' });
      f.replaceTarget({ ...target, expectedProcessId: process.pid + 1 });
      const game = await f.addSource('game', { captureKind });
      assert.equal(game.source.audio, true, 'Another application can share audio without leaving the call.');
      assert.equal(f.captures.length, 0, 'Admission must not capture real audio.');
    });
  }
}

test('announcing a validated window with audio creates neither an encoder nor a PCM capture before Watch', async t => {
  const f = fixture(t);
  await f.join();
  const result = await f.addSource();
  assert.equal(result.kind, 'source');
  assert.equal(result.source.audio, true);
  assert.deepEqual(f.selections, ['window:12345:0']);
  assert.equal(f.endpoints.length, 0);
  assert.equal(f.captures.length, 0);
  assert.equal(f.probes.length, 1);
  assert.equal(f.probes[0].closed, true);
  assert.deepEqual(f.probes[0].target, { kind: 'window', hwnd: 12345, expectedProcessId: 56789,
    expectedProcessCreationTime100ns: '123456789' });
  assert.equal(f.probes[0].options.video.bitrateKbps, video.maxBitrateKbps);
  assert.equal(f.probes[0].options.video.scaleMode, 'fit');
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
  const stats = await f.command({ action: 'stats' });
  assert.equal(stats.publishers.length, 1);
  assert.equal(stats.publishers[0].pipelines.length, 0);
  await f.command({ action: 'source-remove', shareId: result.source.shareId });
  const closed = f.sent.find(value => value.type === 'state' && value.state === 'closed');
  assert.equal(closed.sourceInstanceId, result.source.instanceId);
});

for (const encoder of ['h264_texture_amf', 'obs_nvenc_h264_tex']) {
  test(`${encoder}: only the selected-source probe establishes backend identity`, async t => {
    const f = fixture(t, { encoder });
    await f.join(); await f.participants();
    const { source } = await f.addSource();
    const { capabilities } = await f.invoke({ action: 'capabilities' });
    assert.equal(capabilities.capture, true);
    assert.equal(capabilities.backend, encoder === 'obs_nvenc_h264_tex' ? 'libobs-nvenc' : 'libobs-amf');
    assert.equal(capabilities.requiresSelectionProbe, true, 'Another selection still needs its own probe.');
    await f.command({ action: 'signal', signal: {
      fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
      channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
      subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
    } });
    assert.equal(f.endpoints[0].options.captureEncoder, encoder);
    assert.equal(f.endpoints[0].options.preserveAspectRatio, true);
    assert.equal(f.probes[0].closed, true);
  });
}

for (const screenFormat of ['compatible', 'main', undefined]) {
  test(`the ${screenFormat ?? 'default'} format reaches the H.264 source probe and publisher (#858)`, async t => {
    const f = fixture(t, { encoder: 'h264_texture_amf', compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'] });
    await f.join(); await f.participants();
    const { source } = await f.addSource(undefined, { video: { width: 3840, height: 2160, fps: 120, maxBitrateKbps: 80000 },
      ...(screenFormat ? { screenFormat } : {}) });
    const compatible = screenFormat === 'compatible';
    // The format is an H.264 profile, never a codec filter (#890): Automatic tries AV1 first in every format.
    assert.equal(f.encodingProbes[0].encoder, 'av1_texture_amf');
    assert.equal(source.codec, 'h264');
    // Firefox decodes Constrained Baseline up to Level 5.2: 4K keeps its size and drops to 64 FPS.
    assert.equal(source.video.fps, compatible ? 64 : 120);
    assert.equal(f.probes[0].options.h264Profile, compatible ? 'constrained-baseline' : 'main');
    await f.command({ action: 'signal', signal: {
      fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
      channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
      subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
    } });
    assert.equal(f.endpoints[0].options.h264Profile, compatible ? 'constrained-baseline' : 'main');
  });

  test(`an AV1 screen ignores the ${screenFormat ?? 'default'} format and never carries an H.264 profile (#890)`, async t => {
    const f = fixture(t, { encoder: 'av1_texture_amf', compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'] });
    await f.join(); await f.participants();
    const { source } = await f.addSource(undefined, { video: { width: 3840, height: 2160, fps: 120, maxBitrateKbps: 80000 },
      ...(screenFormat ? { screenFormat } : {}) });
    assert.equal(source.codec, 'av1');
    assert.equal(source.video.fps, 120, 'the compatible H.264 level ceiling does not apply to AV1');
    assert.equal(f.probes[0].options.encoder, 'av1_texture_amf');
    assert.equal('h264Profile' in f.probes[0].options, false);
    await f.command({ action: 'signal', signal: {
      fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
      channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
      subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
    } });
    assert.equal(f.endpoints[0].options.captureEncoder, 'av1_texture_amf');
    // The native endpoint rejects an AV1 source with an H.264 profile (nativeEndpoint.cjs).
    assert.equal('h264Profile' in f.endpoints[0].options, false);
  });
}

test('a junction above the profile gives probes, sources and cleanup one canonical capture folder', async t => {
  const f = fixture(t, { profileAlias: true });
  const physical = path.join(__dirname, 'modeled-native-profile', 'native-screen-capture');
  await f.join(); await f.participants();
  const { source } = await f.addSource();
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  assert.equal(f.endpoints[0].options.captureDirectory, physical);
  const runs = [...f.encodingProbes, ...f.probes.map(probe => probe.options)].map(options => options.runDirectory);
  assert.ok(runs.length >= 2);
  for (const run of runs) assert.equal(path.dirname(run), physical, 'The helper refuses redirected path components.');
  assert.equal(f.probes[0].closed, true);
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
  assert.ok(f.removedDirectories.every(removed => path.dirname(removed) === physical));
});

for (const captureKind of ['window', 'monitor', 'game']) {
  for (const preserveAspectRatio of [undefined, false, true]) {
    test(`${captureKind}: preview retains target/audio and aspect-ratio=${preserveAspectRatio ?? 'default fit'} without starting PCM`, async t => {
      const f = fixture(t);
      await f.join();
      const { source } = await f.addSource('selected', {
        captureKind, preserveAspectRatio,
        desktopSourceId: captureKind === 'monitor' ? monitorId : `window:12345:${'b'.repeat(64)}`,
      });
      assert.equal(f.probes[0].target.kind, captureKind);
      assert.equal(f.probes[0].options.video.scaleMode, preserveAspectRatio === false ? 'stretch' : 'fit');
      assert.equal(Object.hasOwn(source, 'preserveAspectRatio'), false, 'Scaling is local publisher policy, not a wire field.');
      await f.command({ action: 'preview-start', shareId: source.shareId,
        sourceInstanceId: source.instanceId, presentationId: randomUUID() });
      assert.equal(f.endpoints.length, 1);
      const endpoint = f.endpoints[0];
      assert.equal(endpoint.options.preserveAspectRatio, preserveAspectRatio ?? true);
      assert.equal(endpoint.previewDemand, true); assert.equal(endpoint.demand, 0);
      assert.deepEqual(endpoint.options.target, f.probes[0].target);
      assert.equal(endpoint.options.audio.captureModule.createPacketCapture, f.captureModule.createPacketCapture);
      assert.ok(runtime.NativePcmCaptureHub.matches(endpoint.options.audio.captureHub, endpoint.options.audio.captureModule,
        captureKind === 'monitor' ? { excludePid: process.pid } : { includeWindowId: 12345, expectedProcessId: 56789 }));
      assert.equal(endpoint.options.audio.captureHub.getStats().captureStarts, 0);
      assert.equal(f.captures.length, 0);
    });
  }
}

test('a source kind cannot substitute another target identity before probing', async t => {
  const f = fixture(t);
  await f.join();
  for (const selection of [
    { captureKind: 'window', desktopSourceId: monitorId }, { captureKind: 'game', desktopSourceId: monitorId },
    { captureKind: 'monitor', desktopSourceId: 'window:12345:0' },
    { captureKind: 'monitor', desktopSourceId: 'screen:0:0' },
  ]) await assert.rejects(f.addSource('mismatch', selection), /does not match/);
  assert.equal(f.selections.length + f.probes.length + f.captures.length + f.endpoints.length, 0);
});

test('an unverified probe cannot announce a source or turn static kinds into capture availability', async t => {
  const f = fixture(t, { probeVerified: false });
  await f.join();
  await assert.rejects(f.addSource(), /verified, capture-free encoder probe/);
  const { capabilities } = await f.invoke({ action: 'capabilities' });
  assert.equal(capabilities.capture, false); assert.equal(capabilities.backend, null);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.equal(f.probes[0].closed, true); assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
});

test('encoder probe rejection does not substitute WGC for Game or publish a success-shaped source', async t => {
  const failure = Object.assign(new Error('Modeled unsupported Game encoder'), { code: 'ERR_SCREEN_CAPTURE_ENCODER' });
  const f = fixture(t, { probeFailure: failure });
  await f.join();
  await assert.rejects(f.addSource('selected', { captureKind: 'game' }), /Modeled unsupported Game encoder/);
  assert.equal(f.probes.length, 1); assert.equal(f.probes[0].target.kind, 'game');
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.equal(f.probes[0].closed, true); assert.equal(f.captures.length + f.endpoints.length, 0);
});

test('monitor Stop then rejected window releases its audio reservation and permits retry and call reentry', async t => {
  const f = fixture(t, { probeStopReportsFailure: true });
  await f.join();
  await f.addSource('monitor', { captureKind: 'monitor', desktopSourceId: monitorId });
  await f.command({ action: 'source-remove', shareId: 'monitor' });
  const failure = Object.assign(new Error('The selected window disappeared during native admission.'),
    { code: 'ERR_SCREEN_CAPTURE_SOURCE_LOST' });
  f.setProbeFailure(failure);
  await assert.rejects(f.addSource('rejected-window'), error => error.cause === failure);
  assert.equal(f.probes[1].closed, true);
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 2);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  f.setProbeFailure(null);
  assert.equal((await f.addSource('retry-window')).kind, 'source');
  await f.command({ action: 'leave' });
  await f.join();
  assert.equal((await f.addSource('after-rejoin')).kind, 'source');
  await f.command({ action: 'leave-local' });
  await f.join();
  assert.equal((await f.addSource('after-reconnect')).kind, 'source');
  assert.equal(f.captures.length + f.endpoints.length, 0, 'Source preparation cannot activate PCM or transport.');
});

for (const kind of ['window', 'monitor']) {
  test(`macOS ${kind}: shared-helper retirement releases audio reservations without child exit or listener leaks`, async t => {
    const f = fixture(t, { platform: 'darwin', encoder: 'apple_vt_h264' });
    const target = kind === 'window'
      ? { platform: 'darwin', kind, windowId: 12345, expectedProcessId: 56789, expectedProcessStartTimeUs: '123456789' }
      : { platform: 'darwin', kind, displayId: 1, displayUuid: '11111111-1111-1111-1111-111111111111',
        bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
    f.replaceTarget(target);
    await f.join();
    const options = { captureKind: kind, desktopSourceId: kind === 'monitor' ? monitorId : 'window:12345:0' };
    const failure = Object.assign(new Error('The selected source changed.'), { code: 'ERR_MAC_SOURCE_CHANGED' });
    f.setProbeFailure(failure);
    await assert.rejects(f.addSource('failed-audio', options), error => error.cause === failure);
    f.setProbeFailure(null);
    for (let index = 0; index < 12; ++index) {
      const shareId = `retry-${index}`;
      assert.equal((await f.addSource(shareId, options)).kind, 'source');
      await f.command({ action: 'source-remove', shareId });
    }
    assert.equal(new Set(f.probes.map(probe => probe.child)).size, 1);
    assert.ok(f.probes.every(probe => probe.closed));
    assert.equal(f.probes[0].child.listenerCount('exit'), 0);
    assert.equal(f.probes[0].child.listenerCount('close'), 0);
    assert.equal(f.endpoints.length + f.captures.length, 0);
  });
}

test('macOS does not release audio from a forged snapshot while its original lease still owns resources', async t => {
  const f = fixture(t, { platform: 'darwin', encoder: 'apple_vt_h264', probeRetires: false });
  f.replaceTarget({ platform: 'darwin', kind: 'window', windowId: 12345,
    expectedProcessId: 56789, expectedProcessStartTimeUs: '123456789' });
  await f.join();
  await assert.rejects(f.addSource(), /original macOS capture lease/);
  assert.equal(f.probes[0].snapshot().nativeClosed, true);
  await assert.rejects(f.addSource('another'), /Whole-system screen audio/);
  f.allowProbeRetirement();
  await f.command({ action: 'source-remove', shareId: f.source.shareId });
  assert.equal((await f.addSource('recovered')).kind, 'source');
});

test('IPC error serialization keeps the actual nested cleanup failure instead of only AggregateError', async t => {
  const failure = new AggregateError([new Error('Specific native preparation reason')],
    'Modeled aggregate preparation failure');
  const f = fixture(t, { probeFailure: failure });
  await f.join();
  await assert.rejects(f.addSource(), error => {
    assert.match(error.message, /Modeled aggregate preparation failure/);
    assert.match(error.message, /Specific native preparation reason/);
    assert.equal(error.cause, failure);
    return true;
  });
});

test('nested Game Capture failures preserve an actionable IPC code without changing the public reason', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource('game', { captureKind: 'game' });
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const gameFailure = Object.assign(new Error('Selected game supplied no frames.'),
    { code: 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE' });
  const failure = new AggregateError([new Error('Retirement detail')],
    'Capture failed', { cause: new Error('Wrapper', { cause: gameFailure }) });
  gameFailure.cause = failure;
  f.endpoints[0].options.onError(failure);
  await tick(); await tick();
  const event = f.sent.find(value => value.type === 'error' && value.shareId === source.shareId);
  assert.ok(event);
  assert.equal(event.code, 'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE');
  assert.equal(event.reason, 'capture-failed');
  assert.match(event.message, /Selected game supplied no frames/);
  assert.ok(event.message.length <= 4096);
  assert.equal(shared.nativeScreenEventSchema.safeParse({ ...event, code: 'UNKNOWN' }).success, false);
});

test('an encoder failure tells the renderer its category without changing the public reason', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  f.endpoints[0].options.onError(Object.assign(new Error('The selected hardware codec is not registered for this GPU'),
    { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' }));
  await tick(); await tick();
  const event = f.sent.find(value => value.type === 'error' && value.shareId === source.shareId);
  assert.equal(event?.category, 'encoder');
  assert.equal(event.reason, 'capture-failed');
  assert.equal(event.code, undefined);
  assert.equal(shared.nativeScreenEventSchema.safeParse({ ...event, category: 'unknown' }).success, false);
});

test('AMF level rejection uses unsupported while retaining bounded required/maximum native measurements', async t => {
  const message = 'AMF H264 requires level_idc=60 for 3840x2160@120; selected adapter/runtime reports MaxLevel=52.'
    + ' This rendition is unsupported; no lower-level or software fallback was applied.';
  const native = Object.assign(new Error(message), { code: 'ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED' });
  const failure = new AggregateError([native], 'PRIVATE_PATH_CREDENTIAL');
  native.cause = failure;
  const f = fixture(t, { probeFailure: failure });
  await f.join();
  await assert.rejects(f.addSource(), /MaxLevel=52/);
  const diagnostic = f.logs.find(entry => entry.message === 'Native screen source-admission failed');
  assert.deepEqual(diagnostic.data.nativeDiagnostics, [
    { kind: 'amf-h264-level', requiredLevel: 60, maximumLevel: 52, width: 3840, height: 2160, fps: 120 },
  ]);
  assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_PATH_CREDENTIAL/);
  f.setProbeFailure(null);
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  f.endpoints[0].options.onError(failure);
  await tick(); await tick();
  const event = f.sent.find(value => value.type === 'error' && value.shareId === source.shareId);
  assert.equal(event.reason, 'unsupported');
  assert.match(event.message, /level_idc=60.*MaxLevel=52/);
});

test('preparation failure before process creation still awaits the original bridge stop', async t => {
  const probeStop = deferred();
  const f = fixture(t, { probeFailureBeforeSpawn: new Error('Modeled pre-spawn failure'), probeStop });
  await f.join();
  let settled = false;
  const adding = f.addSource();
  void adding.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(adding, /Modeled pre-spawn failure/);
  await tick();
  assert.equal(f.probes[0].child, undefined);
  assert.equal(f.probes[0].stopCalls, 1);
  assert.equal(settled, false);
  assert.equal(f.removedDirectories.length, f.encodingProbes.length);
  await assert.rejects(f.addSource('another'), /screenShare\.appAudioAlreadyShared/);
  probeStop.resolve();
  await rejected;
  assert.equal(f.probes[0].closed, true);
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.equal(f.captures.length + f.endpoints.length, 0);
});

test('Stop aborts an in-flight selected-source probe and waits for its owned process closure', async t => {
  const gpu = deferred(), f = fixture(t, { gpu });
  await f.join();
  const adding = f.addSource(), rejected = assert.rejects(adding, { name: 'AbortError' });
  await tick();
  assert.equal(f.probes.length, 1); assert.equal(f.probes[0].closed, false);
  await f.command({ action: 'source-remove', shareId: f.source.shareId });
  await rejected;
  assert.equal(f.probes[0].closed, true); assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.equal(f.endpoints.length + f.captures.length, 0);
});

test('a resolved nativeClosed snapshot without the original child exit retains source/audio ownership until retry', async t => {
  const f = fixture(t, { probeRetires: false });
  await f.join();
  await assert.rejects(f.addSource(), /original selected-source probe.*retirement/);
  assert.equal(f.probes[0].snapshot().nativeClosed, true);
  assert.equal(f.probes[0].closed, false); assert.equal(f.removedDirectories.length, f.encodingProbes.length);
  await assert.rejects(f.addSource(), /already exists/);
  await assert.rejects(f.addSource('another'), /screenShare\.appAudioAlreadyShared/);
  await assert.rejects(f.command({ action: 'source-remove', shareId: f.source.shareId }), /original selected-source probe/);
  f.allowProbeRetirement();
  await f.command({ action: 'source-remove', shareId: f.source.shareId });
  assert.equal(f.probes[0].closed, true); assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
  assert.equal((await f.addSource()).kind, 'source');
});

test('a shared monitor identity is read on admission and display changes, never by the periodic source check', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  await f.addSource('selected', { captureKind: 'monitor', desktopSourceId: monitorId });
  const admitted = f.monitorReads();
  assert.ok(admitted > 0, 'Admission verifies the selected monitor identity.');
  // The source check runs every 250 ms; a device identity read there froze every screen behind slow registry writers.
  await elapse(800);
  assert.equal(f.monitorReads(), admitted, 'An unchanged display configuration is never re-enumerated.');
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  f.replaceMonitor(structuredClone(monitorTarget));
  await elapse(350);
  assert.equal(f.monitorReads(), admitted + 1, 'A display change is verified once.');
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1, 'An unchanged monitor keeps its source.');
});

test('a selected monitor bounds change or disconnect retires its armed metadata and requires reselection', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource('selected', { captureKind: 'monitor', desktopSourceId: monitorId });
  f.replaceMonitor({ ...monitorTarget, bounds: { ...monitorTarget.bounds, width: 1280 } });
  await elapse(350);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.ok(f.sent.some(value => value.type === 'error' && value.sourceInstanceId === source.instanceId
    && value.reason === 'source-unavailable' && /explicitly/.test(value.message)));
  await assert.rejects(f.addSource('selected', { captureKind: 'monitor', desktopSourceId: monitorId }), /Select it again/);
  f.replaceMonitor(null);
  await assert.rejects(f.addSource('selected', { captureKind: 'monitor', desktopSourceId: monitorId }), /Select it again/);
  assert.equal(f.captures.length + f.endpoints.length, 0);
  assert.equal(f.probes.length, 1);
});

test('retiring a missing or already retired call is idempotent without accepting other operations', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.command({ action: 'leave-local' }), { kind: 'ok' });
  await assert.rejects(f.command({ action: 'stats' }), { name: 'AbortError' });
  await f.join();
  await f.addSource();
  await f.command({ action: 'leave' });
  assert.deepEqual(await f.command({ action: 'leave' }), { kind: 'ok' });
  assert.deepEqual(await f.command({ action: 'leave-local' }), { kind: 'ok' });
  await assert.rejects(f.command({ action: 'stats' }), { name: 'AbortError' });
});

test('closing the selected window retires its announcement with zero viewers and no capture', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  f.closeWindow();
  await elapse(350);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.ok(f.sent.some(event => event.type === 'state' && event.state === 'closed'
    && event.sourceInstanceId === source.instanceId));
  assert.equal(f.endpoints.length + f.captures.length, 0);
});

test('a covered browser window warns only once its content stops updating, once per transition', async t => {
  const elapse = sourceChecks(t);
  const occlusionEvents = f => f.sent.filter(event => event.type === 'source-occlusion');
  const f = fixture(t);
  await f.join();
  f.setWindowProcessPath(String.raw`C:\Program Files\Mozilla Firefox\firefox.exe`);
  f.setWindowOccluded(false);
  f.setFrameProbeMode('painting');
  const { source } = await f.addSource();
  assert.equal(f.logs.find(entry => entry.message === 'Native screen source-admitted').data.occlusionEngine, 'firefox');
  await elapse(1150);
  assert.equal(f.startedFrameProbes(), 0, 'Visible windows are never frame-probed.');
  f.setWindowOccluded(true);
  await elapse(3300);
  assert.deepEqual(occlusionEvents(f), [], 'A covered browser that keeps painting still streams and stays silent.');
  assert.equal(f.frameProbes.size, 1);
  f.setFrameProbeMode('frozen');
  await elapse(1000);
  assert.deepEqual(occlusionEvents(f), [], 'One sample without new frames is not yet a frozen window.');
  await elapse(1300);
  assert.deepEqual(occlusionEvents(f).map(({ occluded, engine, shareId, sourceInstanceId, publisherSessionId }) =>
    ({ occluded, engine, shareId, sourceInstanceId, publisherSessionId })),
  [{ occluded: true, engine: 'firefox', shareId: source.shareId, sourceInstanceId: source.instanceId,
    publisherSessionId: f.config.sessionId }]);
  assert.equal(shared.nativeScreenEventSchema.parse(occlusionEvents(f)[0]).type, 'source-occlusion');
  await elapse(1100);
  assert.equal(occlusionEvents(f).length, 1, 'Only transitions are reported.');
  f.setFrameProbeMode('painting');
  await elapse(1100);
  assert.deepEqual(occlusionEvents(f).map(event => event.occluded), [true, false], 'Resumed painting clears the warning.');
  f.setWindowOccluded(false);
  await elapse(1100);
  assert.equal(f.frameProbes.size, 0, 'Uncovering stops the probe.');
  assert.equal(f.startedFrameProbes(), 1);
  assert.deepEqual(f.logs.filter(entry => entry.message === 'Native screen source-occlusion')
    .map(entry => [entry.level, entry.data.occluded, entry.data.engine, typeof entry.data.contentFrames]),
  [['WARN', true, 'firefox', 'number'], ['INFO', false, 'firefox', 'number']]);
  assert.ok(f.logs.some(entry => entry.message === 'Native screen source-frame-probe' && entry.data.frames > 0));
  f.setWindowOccluded(new TypeError('modeled occlusion failure'));
  await elapse(1100);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1, 'Occlusion probing never retires the source.');
  assert.ok(f.logs.some(entry => entry.message === 'Native screen source-occlusion failed' && entry.level === 'ERROR'));
  assert.deepEqual(f.errors, []);
});

test('without a working content frame probe a covered browser window warns from coverage alone', async t => {
  const elapse = sourceChecks(t);
  for (const mode of ['unavailable', 'failed', new TypeError('modeled probe start failure')]) {
    const f = fixture(t);
    await f.join();
    f.setWindowProcessPath(String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`);
    f.setWindowOccluded(true);
    f.setFrameProbeMode(mode);
    await f.addSource();
    await elapse(1150);
    assert.deepEqual(f.sent.filter(event => event.type === 'source-occlusion'), [], String(mode));
    await elapse(1100);
    assert.deepEqual(f.sent.filter(event => event.type === 'source-occlusion').map(event => [event.occluded, event.engine]),
      [[true, 'chromium']], String(mode));
    assert.equal(f.frameProbes.size, 0, String(mode));
    assert.ok(f.logs.some(entry => entry.message === (mode === 'unavailable'
      ? 'Native screen source-frame-probe-unavailable' : 'Native screen source-frame-probe failed')), String(mode));
    assert.deepEqual(f.errors, []);
  }
});

test('retiring a covered browser source stops its content frame probe', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  f.setWindowProcessPath(String.raw`C:\Program Files\Mozilla Firefox\firefox.exe`);
  f.setWindowOccluded(true);
  f.setFrameProbeMode('painting');
  const { source } = await f.addSource();
  await elapse(1150);
  assert.equal(f.frameProbes.size, 1);
  await f.command({ action: 'source-remove', shareId: source.shareId });
  assert.equal(f.frameProbes.size, 0);
  assert.equal(f.startedFrameProbes(), 1);
});

test('non-browser windows and Chromium browsers are classified at admission without polling unrelated windows', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  f.setWindowProcessPath(String.raw`C:\Windows\System32\notepad.exe`);
  f.setWindowOccluded(true);
  await f.addSource('plain-window');
  assert.equal(f.logs.find(entry => entry.message === 'Native screen source-admitted').data.occlusionEngine, undefined);
  await elapse(2300);
  assert.deepEqual(f.sent.filter(event => event.type === 'source-occlusion'), []);
  assert.equal(f.startedFrameProbes(), 0, 'Windows that keep painting while covered are never frame-probed.');
  assert.equal(occlusion.browserOcclusionEngine(String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`), 'chromium');
  assert.equal(occlusion.browserOcclusionEngine(String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\MSEDGE.EXE`), 'chromium');
  assert.equal(occlusion.browserOcclusionEngine(String.raw`C:\Program Files\LibreWolf\librewolf.exe`), 'firefox');
  assert.equal(occlusion.browserOcclusionEngine(String.raw`C:\Users\x\AppData\Local\Programs\Microsoft VS Code\Code.exe`), null,
    'Plain Electron apps keep painting while covered and must not warn.');
  assert.equal(occlusion.browserOcclusionEngine(null), null);
});

test('minimized and hidden windows retain their identity but a reused process does not', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  await f.addSource();
  f.pauseWindow(true);
  await elapse(350);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(f.errors.length, 0);
  f.pauseWindow(false);
  f.replaceWindowProcess();
  await elapse(350);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.equal(f.endpoints.length + f.captures.length, 0);
});

test('source visibility resets the preview decoder and updates the same active pipeline without another capture packet', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId, sourceInstanceId: source.instanceId,
    presentationId: randomUUID() });
  assert.equal(f.endpoints.length, 1);
  const endpoint = f.endpoints[0];
  const visibility = () => f.sent.filter(event => event.type === 'source-visibility');
  await elapse(350);
  assert.deepEqual(visibility(), [], 'A visible window never reports a visibility change.');
  f.pauseWindow(true);
  await elapse(350);
  assert.equal(endpoint.paused, true);
  assert.equal(endpoint.closed, false);
  assert.equal(f.sent.filter(event => event.type === 'preview-state').at(-1).state, 'paused');
  await elapse(400);
  assert.deepEqual(visibility().map(({ hidden, shareId, sourceInstanceId, publisherSessionId }) =>
    ({ hidden, shareId, sourceInstanceId, publisherSessionId })),
  [{ hidden: true, shareId: source.shareId, sourceInstanceId: source.instanceId, publisherSessionId: f.config.sessionId }]);
  assert.equal(shared.nativeScreenEventSchema.parse(visibility()[0]).type, 'source-visibility');
  await elapse(350);
  assert.equal(visibility().length, 1, 'Only transitions are reported.');
  f.pauseWindow(false);
  await elapse(350);
  assert.equal(endpoint.paused, false);
  assert.equal(f.sent.filter(event => event.type === 'preview-state').at(-1).state, 'waiting');
  assert.deepEqual(visibility().map(event => event.hidden), [true, false]);
  assert.equal(f.endpoints.length, 1);
  assert.deepEqual(f.errors, []);
});

test('a window hidden right before it closes is reported as closed, never as minimized', async t => {
  const elapse = sourceChecks(t);
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId, sourceInstanceId: source.instanceId,
    presentationId: randomUUID() });
  const pausedPreview = () => f.sent.some(event => event.type === 'preview-state' && event.state === 'paused');
  f.pauseWindow(true);
  await elapse(SOURCE_CHECK_MS);
  assert.ok(pausedPreview(), 'One source check observed the hidden window.');
  f.closeWindow();
  await elapse(350);
  assert.ok(f.sent.some(event => event.type === 'state' && event.state === 'closed'
    && event.sourceInstanceId === source.instanceId));
  assert.deepEqual(f.sent.filter(event => event.type === 'source-visibility'), []);
});

test('native diagnostics are source-instance scoped and do not start capture when nobody is watching', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  const query = { action: 'diagnostics', publisherSessionId: f.config.sessionId,
    shareId: source.shareId, sourceInstanceId: source.instanceId };
  const diagnostics = await f.command(query);
  assert.deepEqual(diagnostics, { kind: 'diagnostics', sourceInstanceId: source.instanceId,
    presentationId: null, viewers: 0, endpoints: [] });
  assert.equal(f.endpoints.length + f.captures.length, 0);
  for (const stale of [
    { ...query, sourceInstanceId: randomUUID() },
    { ...query, presentationId: randomUUID() },
    { ...query, publisherSessionId: 'someone-else' },
  ]) assert.deepEqual(await f.command(stale), { kind: 'diagnostics-retired' });
  await f.command({ action: 'source-remove', shareId: source.shareId });
  assert.deepEqual(await f.command(query), { kind: 'diagnostics-retired' });
  assert.equal(f.errors.length, 0, 'A superseded metrics request must not become an IPC error.');
});
test('diagnostics of a mapped publisher awaiting real retirement are explicitly unavailable', async t => {
  const f = fixture(t), gate = deferred();
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  let closing = false;
  endpoint.close = async () => { closing = true; await gate.promise; return close(); };
  const removing = f.command({ action: 'source-remove', shareId: source.shareId });
  try {
    await tick();
    assert.equal(closing, true);
    assert.deepEqual(await f.command({ action: 'diagnostics', publisherSessionId: f.config.sessionId,
      shareId: source.shareId, sourceInstanceId: source.instanceId }), { kind: 'diagnostics-retired' });
    assert.equal(f.errors.length, 0);
  } finally { gate.resolve(); await removing; }
});

test('pending diagnostics cannot return an old source after same-share quality replacement', async t => {
  const f = fixture(t), gate = deferred();
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0], diagnostics = endpoint.diagnostics.bind(endpoint);
  endpoint.diagnostics = async () => { await gate.promise; return diagnostics(); };
  const query = { action: 'diagnostics', publisherSessionId: f.config.sessionId,
    shareId: source.shareId, sourceInstanceId: source.instanceId };
  const pending = f.command(query);
  const fresh = (await f.addSource(source.shareId, {
    replacesSourceInstanceId: source.instanceId, video: { ...video, fps: 30 },
  })).source;
  gate.resolve();
  assert.deepEqual(await pending, { kind: 'diagnostics-retired' });
  assert.equal((await f.command({ ...query, sourceInstanceId: fresh.instanceId })).kind, 'diagnostics');
  assert.equal((await f.command({ action: 'stats' })).publishers[0].source.instanceId, fresh.instanceId);
  assert.equal(f.errors.length, 0);
});

test('pending receive diagnostics cannot outlive Stop or contaminate a fresh Watch', async t => {
  const f = fixture(t, { role: 'viewer' }), gate = deferred();
  await f.join(); await f.participants();
  const watched = await f.watch();
  await f.accepted(f.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0], diagnostics = endpoint.diagnostics.bind(endpoint);
  endpoint.diagnostics = async () => { await gate.promise; return diagnostics(); };
  const query = { action: 'diagnostics', publisherSessionId: 'publisher', shareId: f.source.shareId,
    sourceInstanceId: f.source.instanceId, presentationId: watched.presentationId };
  const pending = f.command(query);
  await f.command({ action: 'stop', publisherSessionId: 'publisher', shareId: f.source.shareId,
    presentationId: watched.presentationId });
  const fresh = await f.watch();
  gate.resolve();
  assert.deepEqual(await pending, { kind: 'diagnostics-retired' });
  assert.equal((await f.command({ ...query, presentationId: fresh.presentationId })).kind, 'diagnostics');
  assert.equal((await f.command({ action: 'stats' })).subscriptions.length, 1);
  assert.equal(f.errors.length, 0);
});

test('active diagnostic failures remain visible rather than becoming a retirement reply', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  f.endpoints[0].diagnostics = async () => { throw new Error('Malformed active native snapshot.'); };
  await assert.rejects(f.command({ action: 'diagnostics', publisherSessionId: f.config.sessionId,
    shareId: source.shareId, sourceInstanceId: source.instanceId }), /Malformed active native snapshot/);
  assert.ok(f.logs.some(entry => entry.level === 'ERROR' && entry.data.action === 'diagnostics'));
});

test('Stop while capability discovery is pending prevents late source admission', async t => {
  const gpu = deferred(), f = fixture(t, { gpu });
  await f.join();
  const adding = f.addSource();
  const rejected = assert.rejects(adding, { name: 'AbortError' });
  await f.command({ action: 'source-remove', shareId: f.source.shareId });
  gpu.resolve(); await rejected;
  assert.equal(f.selections.length, 0);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
});

test('leaving during source preparation cannot attach capture to a subsequent call', async t => {
  const directory = deferred(), f = fixture(t, { directory });
  await f.join();
  const adding = f.addSource(), rejected = assert.rejects(adding, { name: 'AbortError' });
  await tick();
  const leaving = f.command({ action: 'leave' });
  directory.resolve(); await leaving; await rejected;
  assert.equal(f.endpoints.length, 0);
  await assert.rejects(f.command({ action: 'stats' }), { name: 'AbortError' });
  await f.invoke({ action: 'join', ...f.config, callId: randomUUID() });
});

test('window owner changes during asynchronous preparation fail before publication', async t => {
  const directory = deferred(), f = fixture(t, { directory });
  await f.join();
  const adding = f.addSource(), rejected = assert.rejects(adding, /closed or replaced/);
  await tick();
  f.replaceTarget({ hwnd: 12345, expectedProcessId: 56790 });
  directory.resolve(); await rejected;
  assert.equal(f.endpoints.length, 0);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
});

test('pending sources reserve capacity before yielding to asynchronous discovery', async t => {
  const gpu = deferred(), f = fixture(t, { gpu });
  await f.join();
  gpu.resolve();
  const { maximum } = shared.SCREEN_SHARE_LIMITS;
  for (let index = 0; index < maximum - 1; index++) await f.addSource(`screen-${index}`, { audio: false });
  // The last screen and one pending replacement hold their slots while discovery is still running.
  const discovery = deferred();
  gpu.promise = discovery.promise;
  const pending = ['last', 'replacement'].map(id => f.addSource(id, { audio: false }));
  await assert.rejects(f.addSource('overflow'), /limit/);
  await assert.rejects(f.addSource('last'), /already exists/);
  discovery.resolve();
  await Promise.all(pending);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, maximum + 1);
});

test('whole-system audio is reserved before discovery and excludes every other shared audio until retirement', async t => {
  const gpu = deferred(), f = fixture(t, { gpu });
  await f.join();
  const monitor = { captureKind: 'monitor', desktopSourceId: monitorId };
  const pending = f.addSource('system-audio', monitor);
  await assert.rejects(f.addSource('app-audio'), /Whole-system screen audio/);
  await assert.rejects(f.addSource('second-system', monitor), /Whole-system screen audio/);
  const silent = f.addSource('silent-window', { audio: false });
  assert.equal(f.captures.length, 0);
  gpu.resolve(); await Promise.all([pending, silent]);
  await assert.rejects(f.addSource('app-audio'), /Whole-system screen audio/);
  await f.command({ action: 'source-remove', shareId: 'system-audio' });
  assert.equal((await f.addSource('app-audio')).source.audio, true);
  await assert.rejects(f.addSource('system-audio', monitor), /Whole-system screen audio/,
    'Application audio also excludes the whole system mix, which already contains it');
  assert.equal(f.captures.length, 0, 'An audio reservation must not capture before Watch.');
});

test('applications share their own audio side by side, but one application is never captured twice', async t => {
  // Two processes behind one modeled window: the source monitor must not compare them meanwhile.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t);
  await f.join();
  const window = process => ({ kind: 'window', hwnd: 12345, expectedProcessId: process, expectedProcessCreationTime100ns: '123456789' });
  assert.equal((await f.addSource('first-app')).source.audio, true);
  await assert.rejects(f.addSource('same-app'), /screenShare\.appAudioAlreadyShared/);
  assert.equal((await f.addSource('same-app-silent', { audio: false })).source.audio, false);
  f.replaceTarget(window(56790));
  assert.equal((await f.addSource('second-app')).source.audio, true, 'Another application keeps its own audio');
  await assert.rejects(f.addSource('system-audio', { captureKind: 'monitor', desktopSourceId: monitorId }),
    /Whole-system screen audio/);
  await f.command({ action: 'source-remove', shareId: 'first-app' });
  f.replaceTarget(window(56789));
  assert.equal((await f.addSource('first-app-again')).source.audio, true, 'Retirement releases the application');
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 3);
  assert.equal(f.captures.length, 0);
});

test('a launcher and the game it opened never both share the game\'s audio', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t);
  await f.join();
  const window = process => ({ kind: 'window', hwnd: 12345, expectedProcessId: process, expectedProcessCreationTime100ns: '123456789' });
  // 56789 is a launcher, 56791 the game it started through a helper (56790); 56792 is unrelated.
  f.setProcessParent(56790, 56789);
  f.setProcessParent(56791, 56790);
  assert.equal((await f.addSource('launcher')).source.audio, true);
  f.replaceTarget(window(56791));
  await assert.rejects(f.addSource('game'), /screenShare\.appAudioAlreadyShared/, 'The launcher already captures its game');
  assert.equal((await f.addSource('game-silent', { audio: false })).source.audio, false);
  f.replaceTarget(window(56792));
  assert.equal((await f.addSource('other-app')).source.audio, true, 'An unrelated application keeps its own audio');
  await f.command({ action: 'source-remove', shareId: 'launcher' });
  f.replaceTarget(window(56791));
  assert.equal((await f.addSource('game')).source.audio, true, 'The game shares its own audio once the launcher stops');
  f.replaceTarget(window(56789));
  await assert.rejects(f.addSource('launcher-again'), /screenShare\.appAudioAlreadyShared/,
    'Nor may the launcher join while its game shares audio');
  assert.equal(f.captures.length, 0);
});

test('without a process snapshot, distinct applications still share audio and one process is never shared twice', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t);
  await f.join();
  const window = process => ({ kind: 'window', hwnd: 12345, expectedProcessId: process, expectedProcessCreationTime100ns: '123456789' });
  f.failProcessSnapshot(new Error('modeled snapshot failure'));
  assert.equal((await f.addSource('first-app')).source.audio, true);
  f.replaceTarget(window(56790));
  assert.equal((await f.addSource('second-app')).source.audio, true, 'An unavailable snapshot does not block the share');
  assert.ok(f.errors.some(values => String(values[0]).includes('process trees')), 'The missing comparison is diagnosed');
  f.replaceTarget(window(56789));
  await assert.rejects(f.addSource('same-app'), /screenShare\.appAudioAlreadyShared/);
});

test('a same-share replacement may give up its audio and take it back only where nothing else holds it', async t => {
  const f = fixture(t);
  await f.join();
  const audible = (await f.addSource()).source;
  const silent = (await f.addSource(audible.shareId, { replacesSourceInstanceId: audible.instanceId, audio: false })).source;
  assert.equal(silent.audio, false);
  assert.notEqual(silent.instanceId, audible.instanceId);
  assert.equal((await f.addSource('same-app-again')).source.audio, true, 'Withdrawn audio no longer reserves the application');
  await assert.rejects(f.addSource(audible.shareId, { replacesSourceInstanceId: silent.instanceId }),
    /screenShare\.appAudioAlreadyShared/, 'Taking the audio back respects the application another share holds');
  await f.command({ action: 'source-remove', shareId: 'same-app-again' });
  const restored = (await f.addSource(audible.shareId, { replacesSourceInstanceId: silent.instanceId })).source;
  assert.equal(restored.audio, true);
  assert.equal(restored.shareId, audible.shareId);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(f.captures.length, 0);
});

test('a silent screen takes over the system sound once the screen that carried it stops', async t => {
  const f = fixture(t);
  await f.join();
  const monitor = { captureKind: 'monitor', desktopSourceId: monitorId };
  await f.addSource('first-screen', monitor);
  const second = (await f.addSource('second-screen', { ...monitor, audio: false })).source;
  await assert.rejects(f.addSource(second.shareId, { ...monitor, replacesSourceInstanceId: second.instanceId }),
    /Whole-system screen audio/, 'The system sound has one owner at a time');
  await f.command({ action: 'source-remove', shareId: 'first-screen' });
  const audible = (await f.addSource(second.shareId, { ...monitor, replacesSourceInstanceId: second.instanceId })).source;
  assert.equal(audible.audio, true);
  assert.notEqual(audible.instanceId, second.instanceId);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(f.captures.length, 0);
});

test('audio replacement reserves only the exact same-call sources and failed preflight leaves their owners intact', async t => {
  const f = fixture(t);
  await f.join();
  const old = (await f.addSource('old-audio', { captureKind: 'game' })).source;
  for (const changes of [
    { replacesAudioShareIds: ['missing'] }, { replacesAudioShareIds: [old.shareId], audio: false },
  ]) await assert.rejects(f.addSource('invalid', changes), /existing audible sources/);
  await assert.rejects(f.addSource('duplicate', { replacesAudioShareIds: [old.shareId, old.shareId] }));
  const otherCallId = randomUUID();
  await f.invoke({ ...f.config, callId: otherCallId, action: 'join' });
  await assert.rejects(f.invoke({
    action: 'source-add', callId: otherCallId, shareId: 'cross-call', desktopSourceId: monitorId,
    captureKind: 'monitor', video, audio: true, audioBitrateKbps: 128, replacesAudioShareIds: [old.shareId],
  }), /existing audible sources/);
  await f.invoke({ action: 'leave', callId: otherCallId });
  f.setProbeFailure(new Error('Replacement preflight failed'));
  await assert.rejects(f.addSource('new-audio', {
    captureKind: 'monitor', desktopSourceId: monitorId, replacesAudioShareIds: [old.shareId],
  }), /preflight failed/);
  f.setProbeFailure(null);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(f.sent.some(event => event.shareId === old.shareId && event.state === 'closed'), false);
  await f.addSource('new-audio', {
    captureKind: 'monitor', desktopSourceId: monitorId, replacesAudioShareIds: [old.shareId],
  });
  await assert.rejects(f.addSource('third-audio', { replacesAudioShareIds: [old.shareId] }), /Whole-system screen audio/);
  assert.equal(f.captures.length, 0);
  await f.command({ action: 'source-remove', shareId: 'new-audio' });
  await assert.rejects(f.addSource('unrelated-audio'), /screenShare\.appAudioAlreadyShared/);
});

test('same-share quality preflight preserves the running instance on failure and retires it only after acceptance', async t => {
  const f = fixture(t);
  await f.join();
  let current = (await f.addSource()).source;
  await f.command({ action: 'preview-start', shareId: current.shareId,
    sourceInstanceId: current.instanceId, presentationId: randomUUID() });
  const first = f.endpoints[0];
  const selected = { width: 1280, height: 720, fps: 30, maxBitrateKbps: 3000 };
  f.setProbeFailure(new Error('Modeled unsupported encoder profile'));
  await assert.rejects(f.addSource(current.shareId, {
    replacesSourceInstanceId: current.instanceId, video: selected,
  }), /unsupported encoder profile/);
  assert.equal(first.closed, false);
  assert.equal(f.sent.some(event => event.state === 'closed' && event.sourceInstanceId === current.instanceId), false);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  f.setProbeFailure(null);
  for (const nextVideo of [selected, { ...selected, fps: 120 }, { ...selected, fps: 120, maxBitrateKbps: 20000 }, video]) {
    const old = current, endpoint = f.endpoints.at(-1);
    current = (await f.addSource(old.shareId, { replacesSourceInstanceId: old.instanceId, video: nextVideo })).source;
    assert.equal(current.shareId, old.shareId);
    assert.notEqual(current.instanceId, old.instanceId);
    assert.equal(current.audio, true);
    assert.equal(endpoint.closed, true);
    assert.deepEqual(current.video, nextVideo);
    assert.equal(f.sent.filter(event => event.state === 'closed' && event.sourceInstanceId === old.instanceId).length, 1);
    await f.command({ action: 'preview-start', shareId: current.shareId,
      sourceInstanceId: current.instanceId, presentationId: randomUUID() });
    assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  }
  await assert.rejects(f.addSource(current.shareId, {
    replacesSourceInstanceId: first.options.source.instanceId, video: selected,
  }), /exact existing source/);
  await assert.rejects(f.addSource(current.shareId, {
    replacesSourceInstanceId: current.instanceId, desktopSourceId: monitorId, captureKind: 'monitor', video: selected,
  }), /exact existing source/);
  assert.equal(f.endpoints.at(-1).closed, false);
});

test('Stop during same-share quality preflight aborts the reservation before retiring the exact old source', async t => {
  const gpu = deferred(), nextProbe = deferred(), f = fixture(t, { gpu });
  await f.join();
  gpu.resolve();
  const old = (await f.addSource()).source;
  await f.command({ action: 'preview-start', shareId: old.shareId,
    sourceInstanceId: old.instanceId, presentationId: randomUUID() });
  gpu.promise = nextProbe.promise;
  const pending = assert.rejects(f.addSource(old.shareId, {
    replacesSourceInstanceId: old.instanceId, video: { ...video, fps: 30 },
  }), { name: 'AbortError' });
  await tick();
  assert.equal(f.endpoints[0].closed, false);
  await f.command({ action: 'source-remove', shareId: old.shareId });
  await pending;
  nextProbe.resolve();
  await tick();
  assert.equal(f.endpoints[0].closed, true);
  assert.equal(f.endpoints.length, 1);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  assert.equal(f.sent.filter(event => event.state === 'closed' && event.sourceInstanceId === old.instanceId).length, 1);
});

test('quality replacement with an unacknowledged old audio retirement cannot admit a second owner', async t => {
  const f = fixture(t);
  await f.join();
  const old = (await f.addSource()).source;
  await f.command({ action: 'preview-start', shareId: old.shareId,
    sourceInstanceId: old.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0], hub = endpoint.options.audio.captureHub, close = hub.close.bind(hub);
  hub.close = async () => { throw new Error('Modeled retained PCM owner'); };
  await assert.rejects(f.addSource(old.shareId, {
    replacesSourceInstanceId: old.instanceId, video: { ...video, fps: 30 },
  }), /retirement reported failures/);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(endpoint.closed, true);
  assert.equal(hub.getStats().closed, false);
  assert.equal(f.endpoints.length, 1);
  hub.close = close;
  await f.command({ action: 'source-remove', shareId: old.shareId });
  assert.equal(hub.getStats().closed, true);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
});

test('replacement preview cannot activate PCM before the prior owner retires', async t => {
  const f = fixture(t);
  await f.join();
  const old = (await f.addSource('old-audio')).source;
  const next = (await f.addSource('new-audio', {
    captureKind: 'monitor', desktopSourceId: monitorId, replacesAudioShareIds: [old.shareId],
  })).source;
  await assert.rejects(f.command({
    action: 'preview-start', shareId: next.shareId, sourceInstanceId: next.instanceId, presentationId: randomUUID(),
  }), /must give up their audio/);
  assert.equal(f.endpoints.length, 0);
  assert.equal(f.captures.length, 0);
  assert.equal(f.sent.some(event => event.shareId === old.shareId && event.state === 'closed'), false);
});

test('cancelling replacement admission releases its reservation without cancelling the old audio owner', async t => {
  const f = fixture(t);
  await f.join();
  const old = (await f.addSource('old-audio')).source;
  const replacement = { captureKind: 'monitor', desktopSourceId: monitorId, replacesAudioShareIds: [old.shareId] };
  const pending = f.addSource('new-audio', replacement);
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await f.command({ action: 'source-remove', shareId: 'new-audio' });
  await rejected;
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  assert.equal(f.sent.some(event => event.shareId === old.shareId && event.state === 'closed'), false);
  const retried = (await f.addSource('new-audio', replacement)).source;
  assert.equal(retried.audio, true);
  assert.equal(f.captures.length, 0);
});

test('same-call game/window to monitor swaps retire PCM, reset selectors and reject stale deliveries', async t => {
  const active = new Set(), nativeCaptures = [];
  let stopFailure = false, captureFailure = false;
  const f = fixture(t, { packetCapture(selection, onEvent) {
    assert.equal(active.size, 0, 'Exclusive PCM acquisition cannot overlap during a source swap');
    const closed = deferred();
    const capture = {
      selection, onEvent, closed: false,
      getStats: () => ({ state: capture.closed ? 'closed' : 'capturing' }),
    };
    active.add(capture); nativeCaptures.push(capture);
    const ready = { type: 'ready', sessionId: randomUUID(), format: { sampleRate: 48000, channels: 2 } };
    if (!captureFailure) onEvent(ready);
    return {
      ready: captureFailure ? Promise.reject(new Error('Selected PCM acquisition failed')) : Promise.resolve(ready),
      closed: closed.promise, getStats: capture.getStats,
      async stop() {
        if (stopFailure) throw new Error('PCM worker retirement failed');
        capture.closed = true; active.delete(capture); closed.resolve();
      },
    };
  } });
  const watch = source => f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  await f.join(); await f.participants();
  let previous = null, previousEndpoint = null, previousPackets = null;
  for (const [index, kind] of ['game', 'monitor', 'window', 'monitor', 'game'].entries()) {
    const source = (await f.addSource(`swap-${index}`, {
      captureKind: kind, desktopSourceId: kind === 'monitor' ? monitorId : 'window:12345:0',
      ...(previous ? { replacesAudioShareIds: [previous.shareId] } : {}),
    })).source;
    assert.equal(nativeCaptures.length, index, 'Admission/preflight alone never opens a PCM capture');
    if (previous) {
      const oldCapture = nativeCaptures.at(-1);
      const oldCount = previousPackets.length;
      if (index === 1) {
        stopFailure = true;
        await assert.rejects(f.command({ action: 'source-remove', shareId: previous.shareId }), /retirement reported failures/);
        assert.equal(active.size, 1, 'Failed retirement retains the real PCM obligation');
        assert.equal((await f.command({ action: 'stats' })).publishers.length, 2);
        stopFailure = false;
      }
      await f.command({ action: 'source-remove', shareId: previous.shareId });
      assert.equal(oldCapture.closed, true);
      assert.equal(previousEndpoint.options.audio.captureHub.getStats().closed, true);
      oldCapture.onEvent({ type: 'packet', sequence: 999, pcm: Buffer.alloc(8) });
      assert.equal(previousPackets.length, oldCount, 'Detached subscribers cannot receive late old-source PCM');
    }
    await watch(source);
    const endpoint = f.endpoints.at(-1);
    const selection = kind === 'monitor' ? { excludePid: process.pid }
      : { includeWindowId: 12345, expectedProcessId: 56789 };
    assert.equal(endpoint.options.source.instanceId, source.instanceId);
    assert.notEqual(source.instanceId, previous?.instanceId);
    assert.equal(endpoint.options.target.kind, kind);
    assert.ok(runtime.NativePcmCaptureHub.matches(endpoint.options.audio.captureHub, endpoint.options.audio.captureModule, selection));
    assert.notEqual(endpoint.options.audio.captureHub, previousEndpoint?.options.audio.captureHub);
    const packets = [];
    const subscription = endpoint.options.audio.captureHub.subscribe(selection, event => packets.push(event));
    await subscription.ready;
    const capture = nativeCaptures.at(-1);
    assert.deepEqual(capture.selection, { ...selection, overflowMode: 'discontinue' });
    const packet = { type: 'packet', sequence: 1, pcm: Buffer.from([1, 2, 3, 4]) };
    capture.onEvent(packet);
    assert.equal(packets.at(-1), packet, 'The production hub forwards the modeled packet payload unchanged');
    if (previous) {
      await f.command({ action: 'source-remove', shareId: previous.shareId });
      assert.equal(active.size, 1, 'A late old Stop cannot stop the replacement capture');
    }
    previous = source; previousEndpoint = endpoint; previousPackets = packets;
  }
  await f.command({ action: 'source-remove', shareId: previous.shareId });
  assert.equal(active.size, 0);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  captureFailure = true;
  const failed = (await f.addSource('failed-audio', { captureKind: 'monitor', desktopSourceId: monitorId })).source;
  await watch(failed);
  const failedSubscription = f.endpoints.at(-1).options.audio.captureHub.subscribe({ excludePid: process.pid }, () => {});
  await assert.rejects(failedSubscription.ready, /Selected PCM acquisition failed/);
  await tick();
  assert.ok(f.sent.some(event => event.type === 'error' && event.shareId === failed.shareId
    && event.sourceInstanceId === failed.instanceId), 'PCM readiness failure must reach the real source error boundary');
  await f.command({ action: 'source-remove', shareId: failed.shareId });
  assert.equal(active.size, 0);
  assert.equal(new Set(f.logs.filter(entry => entry.message === 'Native screen source-admitted')
    .map(entry => entry.data.call)).size, 1, 'All swaps remain in the original native call');
});

test('source Stop acknowledges proven retirement despite a cleanup error and permits reuse in the same call', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource('retired-source', { audio: false });
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  endpoint.close = async () => {
    await close();
    throw new Error('Original stop failed after the media owner actually retired');
  };
  const result = await f.command({ action: 'source-remove', shareId: source.shareId });
  assert.equal(result.kind, 'retired-with-errors');
  assert.match(result.error, /Original stop failed/);
  assert.equal(endpoint.closed, true);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
  const replacement = (await f.addSource(source.shareId, { audio: false })).source;
  assert.notEqual(replacement.instanceId, source.instanceId);
  await f.command({ action: 'source-remove', shareId: replacement.shareId });
  await f.service.prepareShutdown();
});

test('Watch Stop acknowledges a closed receiver with cleanup errors without poisoning the next Watch', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants();
  const old = await f.watch();
  await f.accepted(f.sent.findLast(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  endpoint.close = async () => {
    await close();
    throw new Error('Receiver reported failure after actual closure');
  };
  const result = await f.command({ action: 'stop', publisherSessionId: 'publisher',
    shareId: f.source.shareId, presentationId: old.presentationId });
  assert.equal(result.kind, 'retired-with-errors');
  assert.equal(endpoint.closed, true);
  const replacement = await f.watch();
  assert.notEqual(replacement.presentationId, old.presentationId);
  await f.accepted(f.sent.findLast(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  assert.equal(f.endpoints.length, 2);
  assert.equal(f.endpoints[1].closed, false);
  await f.command({ action: 'leave' });
});

test('application shutdown finishes after all original owners retire even if a native close reported an error', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants(); await f.watch();
  await f.accepted(f.sent.findLast(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  endpoint.close = async () => {
    await close();
    throw new Error('Native close failed after proven local retirement');
  };
  await f.service.prepareShutdown();
  assert.equal(endpoint.closed, true);
  assert.equal((await f.command({ action: 'leave' })).kind, 'ok');
  assert.ok(f.logs.some(entry => entry.message === 'Native screen shutdown-locally-retired'));
});

test('shutdown preparation keeps the real Main RPC bridge live until native retirement, then accepts only retired-call goodbye', async t => {
  const f = fixture(t, { role: 'viewer' });
  f.config.mode = 'sfu';
  await f.join(); await f.participants(); await f.watch();
  await f.accepted(f.sent.find(value => value.type === 'signal' && value.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint), send = f.contents.send;
  let pending;
  f.contents.send = (channel, value) => {
    if (value.type === 'rpc' && value.method === shared.MessageType.SFU_CLOSE_WEBRTC_TRANSPORT) {
      pending = value;
      f.sent.push(value);
    } else send(channel, value);
  };
  endpoint.close = async () => {
    await endpoint.options.rpc(shared.MessageType.SFU_CLOSE_WEBRTC_TRANSPORT,
      { channelId: f.config.channelId, transportId: 'owned-transport' });
    await close();
  };
  const preparing = f.service.prepareShutdown();
  await tick();
  assert.ok(pending);
  assert.equal(endpoint.closed, false);
  await assert.rejects(f.invoke({ ...f.config, callId: randomUUID(), action: 'join' }), { name: 'AbortError' });
  await f.reply({ callId: pending.callId, requestId: pending.requestId, ok: true,
    value: { channelId: f.config.channelId, transportId: 'owned-transport' } });
  await preparing;
  assert.equal(endpoint.closed, true);
  assert.equal((await f.command({ action: 'leave' })).kind, 'ok');
  assert.equal((await f.command({ action: 'leave-local' })).kind, 'ok');
  await assert.rejects(f.invoke({ action: 'leave', callId: randomUUID() }), { name: 'AbortError' });
  await assert.rejects(f.join(), { name: 'AbortError' });
  await f.service.prepareShutdown();
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen call-retirement').length, 1);
});

test('native admission freeze retains control notifications and reply ownership until renderer quiescence', async t => {
  const f = fixture(t);
  await f.join(); await f.participants();
  f.service.freezeAdmissions();
  assert.equal((await f.command({ action: 'producer-remove', producerId: 'retiring-producer' })).kind, 'ok');
  await f.participants();
  await assert.rejects(f.addSource(), { name: 'AbortError' });
  await assert.rejects(f.join(), { name: 'AbortError' });
  assert.ok(f.logs.some(entry => entry.message === 'Native screen command-cancelled'
    && entry.data.action === 'source-add'));
  assert.equal((await f.command({ action: 'leave' })).kind, 'ok');
  await f.service.prepareShutdown();
  assert.equal((await f.command({ action: 'leave' })).kind, 'ok');
  await assert.rejects(f.invoke({ action: 'leave', callId: randomUUID() }), { name: 'AbortError' });
});

test('shutdown preparation retries retained owners without dropping the renderer or admitting new work', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants(); await f.watch();
  await f.accepted(f.sent.find(value => value.type === 'signal' && value.signal.action === 'watch').signal);
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  let retained = true;
  endpoint.close = async () => {
    if (retained) throw new Error('Original native owner has not retired');
    await close();
  };
  await assert.rejects(f.service.prepareShutdown(), /preparation failed/);
  assert.equal(endpoint.closed, false);
  await assert.rejects(f.join(), { name: 'AbortError' });
  retained = false;
  await f.service.prepareShutdown();
  assert.equal(endpoint.closed, true);
  assert.equal((await f.command({ action: 'leave' })).kind, 'ok');
});

for (const initiallyRetained of [false, true]) {
  test(`disconnection during shutdown requires original local closure proof (retained=${initiallyRetained})`, async t => {
    const f = fixture(t, { role: 'viewer' });
    await f.join(); await f.participants(); await f.watch();
    await f.accepted(f.sent.find(value => value.type === 'signal' && value.signal.action === 'watch').signal);
    const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint), send = f.contents.send;
    let retained = initiallyRetained, pending;
    endpoint.close = async () => {
      if (retained) throw new Error('Original GPU/PCM ownership remains unresolved');
      await close();
    };
    f.contents.send = (channel, value) => {
      if (value.type === 'signal' && value.signal.action === 'stop') pending = value;
      else send(channel, value);
    };
    const prepared = f.service.prepareShutdown().then(() => null, error => error);
    await tick();
    assert.ok(pending);
    if (retained) {
      await assert.rejects(f.command({ action: 'leave-local' }), /shutdown reported failures/);
      assert.match((await prepared).message, /preparation failed/);
      assert.equal(endpoint.closed, false);
      retained = false;
      await f.service.prepareShutdown();
    } else {
      const result = await f.command({ action: 'leave-local' });
      assert.equal(result.kind, 'retired-with-errors');
      assert.equal(await prepared, null);
    }
    assert.equal(endpoint.closed, true);
    assert.ok(f.logs.some(entry => entry.message === 'Native screen shutdown-locally-retired'
      && entry.data.remoteAcknowledged === false));
  });
}

test('global application shutdown Retry retires the retained PCM subscriber after a failed stop with real closure', async t => {
  let stopCalls = 0;
  const closed = deferred();
  const f = fixture(t, { packetCapture(_selection, onEvent) {
    const ready = { type: 'ready', sessionId: randomUUID(), format: { sampleRate: 48000, channels: 2 } };
    onEvent(ready);
    return {
      ready: Promise.resolve(ready), closed: closed.promise,
      getStats: () => ({ state: stopCalls ? 'closed' : 'capturing' }),
      async stop() {
        stopCalls++;
        closed.resolve();
        throw new Error('PCM stop reported failure after the actual worker retired');
      },
    };
  } });
  await f.join(); await f.participants();
  const source = (await f.addSource()).source;
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  const hub = f.endpoints[0].options.audio.captureHub;
  const subscription = hub.subscribe({ includeWindowId: 12345, expectedProcessId: 56789 }, () => {});
  await subscription.ready;
  await assert.rejects(f.service.dispose(), /cleanup did not finish/);
  assert.equal(hub.getStats().closed, false);
  assert.equal(hub.getStats().captureClosed, true);
  await f.service.dispose();
  assert.equal(hub.getStats().closed, true);
  assert.equal(subscription.getStats().detached, true);
  assert.equal(stopCalls, 1);
  assert.ok(f.logs.some(entry => entry.message === 'Native screen call-retirement-result' && entry.data.retained));
  assert.ok(f.logs.some(entry => entry.message === 'Native screen call-retirement-result' && !entry.data.retained));
});

test('global shutdown rejects a new call while its existing native owner is still draining', async t => {
  const f = fixture(t), gate = deferred();
  await f.join(); await f.participants();
  const source = (await f.addSource()).source;
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  endpoint.close = async () => { await gate.promise; await close(); };
  const closing = f.service.dispose();
  await tick();
  try {
    await assert.rejects(f.invoke({ ...f.config, callId: randomUUID(), action: 'join' }), { name: 'AbortError' });
    assert.equal(endpoint.closed, false);
  } finally { gate.resolve(); await closing; }
  assert.equal(endpoint.closed, true);
});

test('global shutdown keeps unresolved native ownership blocked across Retry and records its sanitized identity', async t => {
  const f = fixture(t);
  await f.join(); await f.participants();
  const source = (await f.addSource()).source;
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  let released = false;
  endpoint.close = async () => {
    if (!released) throw new Error('Original native engine is still retained');
    await close();
  };
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(f.service.dispose(), /cleanup did not finish/);
      assert.equal(endpoint.closed, false);
    }
    const owner = f.logs.find(entry => entry.message === 'Native screen retained-source-owner');
    assert.equal(owner.data.phase, 'publisher-retirement');
    assert.equal(owner.data.publisherClosed, false);
    assert.match(owner.data.source, /^[a-f0-9]{16}$/);
    assert.notEqual(owner.data.source, source.shareId);
  } finally { released = true; await f.service.dispose(); }
  assert.equal(endpoint.closed, true);
});

test('global shutdown aborts a pending selected-source probe without late media admission', async t => {
  const gpu = deferred(), f = fixture(t, { gpu });
  await f.join();
  const pending = assert.rejects(f.addSource(), { name: 'AbortError' });
  await tick();
  await f.service.dispose();
  await pending;
  gpu.resolve();
  await tick();
  assert.equal(f.endpoints.length, 0);
  assert.equal(f.probes[0].closed, true);
  assert.equal(f.removedDirectories.length, f.encodingProbes.length + 1);
});

test('global shutdown drains an in-flight quality replacement without admitting its new source', async t => {
  const f = fixture(t), gate = deferred();
  await f.join();
  const old = (await f.addSource()).source;
  await f.command({ action: 'preview-start', shareId: old.shareId,
    sourceInstanceId: old.instanceId, presentationId: randomUUID() });
  const prototype = f.probes[0].constructor.prototype, prepare = prototype.prepare;
  t.mock.method(prototype, 'prepare', async function(target, signal) {
    await prepare.call(this, target, signal);
    await gate.promise;
    signal.throwIfAborted();
  });
  const replacing = assert.rejects(f.addSource(old.shareId, {
    replacesSourceInstanceId: old.instanceId, video: { ...video, fps: 60 },
  }), { name: 'AbortError' });
  await tick();
  const stopping = f.service.dispose();
  gate.resolve();
  await Promise.all([stopping, replacing]);
  assert.equal(f.endpoints.length, 1);
  assert.equal(f.endpoints[0].closed, true);
  assert.equal(f.probes.every(probe => probe.closed), true);
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen source-admitted').length, 1);
  assert.ok(f.logs.some(entry => entry.message === 'Native screen call-retirement-result' && !entry.data.retained));
});

test('global shutdown and a source-gone monitor share the same pending endpoint retirement', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t), gate = deferred();
  await f.join(); await f.participants();
  const source = (await f.addSource()).source;
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  let stops = 0;
  endpoint.close = async () => { stops++; await gate.promise; await close(); };
  f.closeWindow();
  t.mock.timers.tick(250);
  const closing = f.service.dispose();
  await tick();
  assert.equal(endpoint.closed, false);
  gate.resolve();
  await closing;
  assert.equal(endpoint.closed, true);
  assert.equal(stops, 1);
});

test('Stop pressed while a lost source is still retiring joins that retirement instead of starting another', async t => {
  // 42.13.11-beta: the shared window closed, the user pressed Stop 4 s later and Main ran
  // two concurrent retirements of the same source, each reporting the same failures.
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture(t), gate = deferred();
  await f.join(); await f.participants();
  const source = (await f.addSource()).source;
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  const endpoint = f.endpoints[0], close = endpoint.close.bind(endpoint);
  endpoint.close = async () => { await gate.promise; await close(); };
  f.closeWindow();
  t.mock.timers.tick(250);
  await tick();
  const stopping = f.command({ action: 'source-remove', shareId: source.shareId });
  await tick();
  gate.resolve();
  await stopping;
  const count = message => f.logs.filter(entry => entry.message === `Native screen ${message}`).length;
  assert.equal(count('source-retirement'), 1);
  assert.equal(count('source-retirement-result'), 1);
  assert.equal(endpoint.closed, true);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
});

test('cancelling pending audio admission releases only its own reservation', async t => {
  const gpu = deferred(), f = fixture(t, { gpu });
  await f.join();
  const old = f.addSource('audio-owner'), rejected = assert.rejects(old, { name: 'AbortError' });
  await f.command({ action: 'source-remove', shareId: 'audio-owner' });
  const replacement = f.addSource('audio-owner');
  gpu.resolve(); await rejected; await replacement;
  await assert.rejects(f.addSource('second-audio'), /screenShare\.appAudioAlreadyShared/);
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
});

test('an authenticated Watch opens the selected source and shares its original capture hub and target', async t => {
  const f = fixture(t);
  await f.join(); await f.participants();
  const { source } = await f.addSource();
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  assert.equal(f.endpoints.length, 1);
  const options = f.endpoints[0].options;
  assert.deepEqual(options.target, { kind: 'window', hwnd: 12345, expectedProcessId: 56789,
    expectedProcessCreationTime100ns: '123456789' });
  assert.ok(options.audio.captureHub instanceof runtime.NativePcmCaptureHub);
  assert.equal(options.audio.output.frame, f.frame);
  assert.equal(options.audio.output.expectedUrl, f.frame.url);
  assert.equal(options.audio.captureHub.getStats().captureStarts, 0);
});

test('a viewer-only codec failure closes that subscription without reporting a source-wide failure', async t => {
  const f = fixture(t);
  await f.join();
  await f.command({ action: 'participants', participants: [
    { sessionId: 'publisher', nativeScreenShares: [] }, { sessionId: 'viewer', nativeScreenShares: [] },
    { sessionId: 'compatible', nativeScreenShares: [] },
  ] });
  const { source } = await f.addSource();
  for (const fromSessionId of ['viewer', 'compatible']) await f.command({ action: 'signal', signal: {
    fromSessionId, targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  assert.equal(f.endpoints.length, 1);
  f.endpoints[0].options.onError(Object.assign(new Error('modeled incompatible decoder'), { code: 'ERR_RTC_ENCODED_FORMAT' }),
    { remoteSessionId: 'viewer' });
  await tick();
  const stats = await f.command({ action: 'stats' });
  assert.equal(stats.publishers[0].viewers, 1);
  assert.equal(stats.publishers[0].pipelines.length, 1);
  assert.equal(f.endpoints[0].closed, false);
  assert.equal(f.sent.some(value => value.type === 'error'), false);
  assert.ok(f.sent.some(value => value.type === 'signal' && value.signal.action === 'closed'
    && value.signal.targetSessionId === 'viewer' && value.signal.reason === 'unsupported'));
  assert.ok(f.errors.some(values => values[0].includes('Screen viewer failed')), 'The failed peer must still be diagnosed.');
});

test('focused local preview starts without spectators, pauses on blur and honors the persisted preference', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  assert.equal(f.endpoints.length, 1);
  assert.equal(f.endpoints[0].demand, 0);
  assert.equal(f.endpoints[0].previewDemand, true);
  assert.equal(f.sent.some(event => event.type === 'signal' || event.type === 'rpc'), false);
  assert.equal(f.captures.length, 0, 'A local video preview never captures application audio.');
  f.endpoints[0].options.onState({ type: 'capture-mode', capture: { mode: 'normal', ready: true } });
  await tick();
  await f.focus(false);
  assert.equal(f.endpoints[0].closed, true);
  assert.equal(f.sent.findLast(event => event.type === 'preview-state').state, 'paused');
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1, 'Blur must not remove the announcement.');
  await f.command({ action: 'preview-preferences', pauseWhenUnfocused: false });
  assert.equal(f.endpoints.length, 2);
  assert.equal(f.endpoints[1].previewDemand, true);
  assert.equal(f.endpoints[1].demand, 0);
  await f.focus(true); await f.focus(false);
  assert.equal(f.endpoints.length, 2);
  assert.equal(f.endpoints[1].closed, false);
  await f.command({ action: 'preview-preferences', pauseWhenUnfocused: true });
  assert.equal(f.endpoints[1].closed, true);
  await f.focus(true);
  assert.equal(f.endpoints.length, 3);
  assert.equal(f.endpoints[2].previewDemand, true);
});

for (const [kind, mode] of [['window', 'normal'], ['game', 'game'], ['game', 'normal']]) {
  test(`initial ${kind} capture confirms ${mode} despite focus changes without spectators`, async t => {
    const f = fixture(t);
    await f.join();
    const { source } = await f.addSource('initial-capture-verification', { captureKind: kind });
    await f.focus(false);
    const presentationId = randomUUID();
    await f.command({ action: 'preview-start', shareId: source.shareId, sourceInstanceId: source.instanceId, presentationId });
    assert.equal(f.endpoints.length, 1, 'Starting a share must verify capture even while the local preview is paused');
    const endpoint = f.endpoints[0];
    assert.equal(endpoint.demand, 0, 'Capture verification must not manufacture a spectator');
    assert.equal(f.sent.findLast(event => event.type === 'preview-state').state, 'paused');
    endpoint.options.onState({ type: 'capture-mode', capture: { mode: kind === 'game' ? 'game' : 'normal', ready: false } });
    for (let index = 0; index < 3; index++) {
      await f.focus(true);
      await f.focus(false);
    }
    assert.equal(f.endpoints.length, 1, 'Focus changes must not repeatedly restart capture verification');
    assert.equal(endpoint.closed, false);
    assert.equal(f.sent.some(event => event.type === 'capture-mode'), false, 'An attempt is still not a confirmed method');
    if (kind === 'game' && mode === 'normal') endpoint.options.onState({ type: 'capture-fallback' });
    endpoint.options.onState({ type: 'capture-mode', capture: { mode, ready: true } });
    await tick();
    assert.deepEqual(f.sent.filter(event => event.type === 'capture-mode').map(event => event.mode), [mode]);
    assert.equal(endpoint.closed, true, 'After confirmation, an unfocused preview without spectators releases capture');
    assert.equal((await f.command({ action: 'stats' })).publishers.length, 1, 'Verification must not stop the share announcement');
    assert.equal(f.sent.some(event => event.type === 'signal' || event.type === 'rpc'), false);
    assert.equal(f.captures.length, 0, 'Verifying the video method must not capture application audio');
    assert.equal(f.sent.findLast(event => event.type === 'preview-state').state, 'paused');
  });
}

test('stopping an unconfirmed screen share cancels verification and ignores its late mode', async t => {
  const f = fixture(t);
  await f.join();
  const { source } = await f.addSource('cancel-capture-verification', { captureKind: 'game' });
  await f.focus(false);
  const presentationId = randomUUID();
  await f.command({ action: 'preview-start', shareId: source.shareId, sourceInstanceId: source.instanceId, presentationId });
  assert.equal(f.endpoints.length, 1);
  const endpoint = f.endpoints[0];
  await f.command({ action: 'source-remove', shareId: source.shareId });
  assert.equal(endpoint.closed, true, 'Cancel must release an in-flight verification immediately');
  const sent = f.sent.length;
  endpoint.options.onState({ type: 'capture-mode', capture: { mode: 'game', ready: true } });
  assert.equal(f.sent.length, sent, 'Retired verification must not confirm a mode in a different presentation');
});

for (const mode of ['normal', 'game']) {
  for (const beforePreview of [false, true]) {
    test(`confirmed native ${mode} method reaches a paused preview without preview frames (${beforePreview ? 'cached' : 'new'} metadata)`, async t => {
      const f = fixture(t);
      await f.join(); await f.participants();
      const { source } = await f.addSource('paused-capture-method', { captureKind: mode === 'game' ? 'game' : 'window' });
      await f.command({ action: 'signal', signal: {
        fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
        channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
        subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
      } });
      const endpoint = f.endpoints[0];
      const notice = { type: 'capture-mode', capture: { mode, ready: true } };
      endpoint.options.onState({ type: 'capture-mode', capture: { mode, ready: false } });
      if (beforePreview) endpoint.options.onState(notice);
      assert.equal(f.sent.some(event => event.type === 'capture-mode'), false, 'A mode requires its owned preview presentation.');
      const presentationId = randomUUID();
      await f.command({ action: 'preview-start', shareId: source.shareId, sourceInstanceId: source.instanceId, presentationId });
      await f.focus(false);
      if (!beforePreview) {
        assert.equal(f.sent.some(event => event.type === 'capture-mode'), false,
          'An attempted mode must not be presented as confirmed, even when the preview is paused');
        endpoint.options.onState(notice);
      }
      assert.deepEqual(f.sent.filter(event => event.type === 'capture-mode'), [{
        type: 'capture-mode', callId: f.config.callId, publisherSessionId: 'publisher',
        shareId: source.shareId, sourceInstanceId: source.instanceId, presentationId, mode,
      }], 'The confirmed method must not depend on receiving or decoding a local preview frame.');
      assert.equal(f.sent.findLast(event => event.type === 'preview-state').state, 'paused');
      assert.equal(endpoint.previewDemand, false, 'Reporting metadata must not resume the paused preview.');
      endpoint.options.onState(notice);
      endpoint.options.onState({ type: 'capture-mode', capture: { mode: mode === 'game' ? 'normal' : 'game', ready: false } });
      assert.equal(f.sent.filter(event => event.type === 'capture-mode').length, 1, 'Unchanged native metadata is emitted once.');
    });
  }
}

test('Game fallback emits one local notice, preserves its announcement/audio hub and starts future profiles in Normal', async t => {
  const f = fixture(t);
  await f.join(); await f.participants();
  const { source } = await f.addSource('game-fallback', { captureKind: 'game', preserveAspectRatio: true });
  const presentationId = randomUUID();
  await f.command({ action: 'preview-start', shareId: source.shareId, sourceInstanceId: source.instanceId, presentationId });
  const endpoint = f.endpoints[0];
  const original = endpoint.options.target;
  endpoint.options.onState({ type: 'capture-mode', capture: { mode: 'game', ready: true } });
  endpoint.options.onState({ type: 'capture-fallback' });
  endpoint.options.onState({ type: 'capture-fallback' });
  assert.equal(f.sent.filter(event => event.type === 'capture-fallback').length, 1);
  assert.equal(f.sent.some(event => event.type === 'error'), false);
  assert.equal((await f.command({ action: 'stats' })).publishers[0].source.instanceId, source.instanceId);
  assert.deepEqual(f.sent.filter(event => event.type === 'capture-mode').map(event => event.mode), ['game'],
    'A fallback attempt must wait for the native Normal method report.');
  endpoint.options.onState({ type: 'capture-mode', capture: { mode: 'normal', ready: false } });
  assert.deepEqual(f.sent.filter(event => event.type === 'capture-mode').map(event => event.mode), ['game'],
    'Attempting Normal must not confirm a successful fallback');
  endpoint.options.onState({ type: 'capture-mode', capture: { mode: 'normal', ready: true } });
  for (let index = 0; index < 3; index++)
    endpoint.options.onPreview({ data: new Uint8Array([1]), timestampUs: 1000 + index, keyframe: true });
  assert.deepEqual(f.sent.filter(event => event.type === 'capture-mode'), ['game', 'normal'].map(mode => ({
    type: 'capture-mode', callId: f.config.callId, publisherSessionId: 'publisher',
    shareId: source.shareId, sourceInstanceId: source.instanceId, presentationId, mode,
  })));
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: '480p30', backend: 'native',
  } });
  const next = f.endpoints[1];
  assert.deepEqual(next.options.target, { ...original, kind: 'window' });
  assert.equal(next.options.preserveAspectRatio, true);
  assert.equal(next.options.audio.captureHub, endpoint.options.audio.captureHub);
  f.replaceWindowProcess();
  assert.throws(next.options.assertSourceCurrent, { code: 'ERR_SCREEN_CAPTURE_SOURCE_LOST' });
});

test('losing application focus pauses only the local preview while an opted-in spectator continues', async t => {
  const f = fixture(t);
  await f.join(); await f.participants();
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  const watch = {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  };
  await f.command({ action: 'signal', signal: watch });
  assert.equal(f.endpoints.length, 1);
  f.endpoints[0].options.onState({ type: 'capture-mode', capture: { mode: 'normal', ready: true } });
  await tick();
  await f.focus(false);
  assert.equal(f.endpoints[0].closed, false);
  assert.equal(f.endpoints[0].demand, 1);
  assert.equal(f.endpoints[0].previewDemand, false);
  const { quality: _quality, backend: _backend, ...scope } = watch;
  await f.command({ action: 'signal', signal: { ...scope, action: 'stop' } });
  assert.equal(f.endpoints[0].closed, true);
  assert.equal((await f.command({ action: 'stats' })).publishers[0].pipelines.length, 0);
});

test('source retirement refuses a late preview before any new MessagePort can be created', async t => {
  const f = fixture(t), gate = deferred();
  await f.join(); await f.participants();
  const { source } = await f.addSource();
  await f.command({ action: 'signal', signal: {
    fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
    channelId: f.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: randomUUID(), action: 'watch', quality: 'source', backend: 'native',
  } });
  const endpoint = f.endpoints[0];
  endpoint.close = async () => { await gate.promise; endpoint.closed = true; };
  const removing = f.command({ action: 'source-remove', shareId: source.shareId });
  try {
    await assert.rejects(f.command({ action: 'preview-start', shareId: source.shareId,
      sourceInstanceId: source.instanceId, presentationId: randomUUID() }), { name: 'AbortError' });
  } finally { gate.resolve(); await removing; }
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
});

test('mute and volume changed before Accepted are applied before the receiver can admit any audio', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants();
  const watched = await f.watch();
  await f.command({ action: 'watch-audio', publisherSessionId: 'publisher', shareId: f.source.shareId,
    presentationId: watched.presentationId, muted: true, volume: .35, sinkId: 'pending-output' });
  assert.equal(f.endpoints.length, 0);
  await f.accepted(f.sent.find(value => value.type === 'signal' && value.signal.action === 'watch').signal);
  assert.equal(f.endpoints.length, 1);
  assert.deepEqual({
    sinkId: f.endpoints[0].options.audio.sinkId, muted: f.endpoints[0].options.audio.muted,
    volume: f.endpoints[0].options.audio.volume,
  }, { sinkId: 'pending-output', muted: true, volume: .35 });
  await f.command({ action: 'watch-audio', publisherSessionId: 'publisher', shareId: f.source.shareId,
    presentationId: watched.presentationId, muted: false, volume: 1.5, sinkId: 'active-output' });
  assert.deepEqual(f.endpoints[0].preferences, { muted: false, volume: 1.5, sinkId: 'active-output' });
  assert.equal(f.endpoints.length, 1);
});

test('overlapping Watches reserve identity immediately and an old Stop cannot cancel a replacement', async t => {
  const gpu = deferred(), f = fixture(t, { gpu, role: 'viewer' });
  await f.join(); await f.participants();
  const oldId = randomUUID(), newId = randomUUID();
  const first = f.watch(oldId), old = assert.rejects(first, { name: 'AbortError' });
  const second = f.watch(newId);
  gpu.resolve(); await old;
  const watched = await second;
  assert.equal(watched.presentationId, newId);
  await f.command({ action: 'stop', publisherSessionId: 'publisher', shareId: f.source.shareId, presentationId: oldId });
  assert.equal((await f.command({ action: 'stats' })).subscriptions.length, 1);
  await assert.rejects(f.command({ action: 'watch-audio', publisherSessionId: 'publisher', shareId: f.source.shareId,
    presentationId: oldId, muted: false, volume: 1 }), { name: 'AbortError' });
});

test('same-document and child-frame navigation preserve the call; main-document navigation invalidates it immediately', async t => {
  const f = fixture(t);
  await f.join(); await f.addSource();
  f.contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  f.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  assert.equal((await f.command({ action: 'stats' })).publishers.length, 1);
  f.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  await assert.rejects(f.command({ action: 'stats' }), { name: 'AbortError' });
  await tick();
  await f.invoke({ action: 'join', ...f.config, callId: randomUUID() });
});

test('renderer loss retires an idle source without sending cleanup requests into another document', async t => {
  const f = fixture(t);
  await f.join(); await f.addSource();
  const messages = f.sent.length;
  f.destroyFrame();
  await tick();
  assert.equal(f.sent.length, messages);
  assert.equal(f.captures.length, 0);
  assert.equal(f.endpoints.length, 0);
});

test('disconnected leave surfaces the missing remote acknowledgement but releases a locally retired call slot', async t => {
  const f = fixture(t, { role: 'viewer' });
  await f.join(); await f.participants();
  await f.watch();
  await f.accepted(f.sent.find(value => value.type === 'signal' && value.signal.action === 'watch').signal);
  const result = await f.command({ action: 'leave-local' });
  assert.equal(result.kind, 'retired-with-errors');
  assert.equal(result.remoteAcknowledged, false);
  assert.match(result.error, /shutdown reported failures/);
  assert.equal(f.endpoints[0].closed, true);
  await assert.rejects(f.command({ action: 'stats' }), { name: 'AbortError' });
  await f.invoke({ ...f.config, callId: randomUUID(), action: 'join' });
});

test('automatic discovery disregards stale manual fields and falls back without announcing capture', async t => {
  const f = fixture(t, { encoder: 'obs_x264', compiledEncoders: ['obs_nvenc_av1_tex', 'obs_x264'] });
  await f.invoke({ action: 'capabilities' });
  assert.equal(f.encodingProbes.length, 0, 'The existing capability command remains a lightweight file check.');
  const result = await f.invoke({ action: 'probe-encoding', probeId: randomUUID(), video, codec: 'av1', encodingMode: 'hardware' });
  assert.equal(result.kind, 'encoding');
  assert.equal(result.availability.selection.encoder, 'obs_x264');
  assert.equal(result.availability.selection.codec, 'h264');
  assert.equal(result.availability.fallback, true);
  assert.equal(result.availability.hardware.available, false);
  assert.match(result.availability.hardware.reason, /unsupported/);
  assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), ['obs_nvenc_av1_tex', 'obs_x264']);
  assert.equal(f.selections.length + f.probes.length + f.captures.length + f.endpoints.length, 0);
  assert.equal(f.removedDirectories.length, 2);
  assert.equal((await f.invoke({ action: 'capabilities' })).capabilities.capture, false);
});

test('main independently admits explicit software AV1 and reports software instead of a hardware backend', async t => {
  const f = fixture(t, { encoder: 'monky_aom_av1' });
  await f.join();
  const result = await f.addSource('av1-software', { encodingMode: 'software', codec: 'av1' });
  assert.equal(result.source.codec, 'av1');
  assert.equal(result.encoding.selection.mode, 'software');
  assert.equal(result.encoding.fallback, false);
  assert.equal(f.probes[0].options.encoder, 'monky_aom_av1');
  assert.equal(f.probes[0].options.video.width, video.width);
  assert.equal((await f.invoke({ action: 'capabilities' })).capabilities.backend, 'libobs-software');
  assert.equal(f.captures.length + f.endpoints.length, 0);
});

test('main exposes proven AMF level fallback in discovery and independently admits Software H264', async t => {
  const message = 'AMF H264 requires level_idc=60 for 3840x2160@120; selected adapter/runtime reports MaxLevel=52.';
  const f = fixture(t, { encoder: 'obs_x264', compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'],
    encodingProbe: async options => {
      if (options.encoder === 'av1_texture_amf')
        throw Object.assign(new Error('AV1 unsupported'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
      if (options.encoder === 'h264_texture_amf')
        throw Object.assign(new Error(message), { code: 'ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED' });
    } });
  const requested = { width: 3840, height: 2160, fps: 120, maxBitrateKbps: 80000 };
  const discovery = await f.invoke({ action: 'probe-encoding', probeId: randomUUID(),
    video: requested, codec: 'auto', encodingMode: 'hardware' });
  assert.deepEqual(discovery.availability.hardware,
    { available: false, reason: message, codes: ['ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED'] });
  assert.equal(discovery.availability.fallback, true);
  assert.equal(discovery.availability.selection.mode, 'software');
  assert.equal(f.probes.length, 0);
  // The fallback toast only names a category; Main's log keeps why each hardware candidate was refused (#490).
  const refusals = f.logs.filter(entry => entry.message === 'Native screen encoder-candidate failed');
  assert.deepEqual(refusals.map(entry => [entry.data.encoder, entry.data.refusal, entry.data.nativeCodes]), [
    ['av1_texture_amf', 'unsupported', ['ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED']],
    ['h264_texture_amf', 'unsupported', ['ERR_SCREEN_CAPTURE_AMF_LEVEL_UNSUPPORTED']],
  ]);
  assert.deepEqual(refusals[1].data.nativeDiagnostics, [
    { kind: 'amf-h264-level', requiredLevel: 60, maximumLevel: 52, width: 3840, height: 2160, fps: 120 },
  ]);
  await f.join();
  const result = await f.addSource('amf-level-fallback', { video: requested, codec: 'auto', encodingMode: 'hardware' });
  assert.equal(result.encoding.hardware.available, false);
  assert.equal(result.encoding.fallback, true);
  assert.equal(result.encoding.selection.encoder, 'obs_x264');
  assert.equal(result.source.codec, 'h264');
  assert.equal(f.probes[0].options.encoder, 'obs_x264');
  assert.equal((await f.invoke({ action: 'capabilities' })).capabilities.backend, 'libobs-software');
});

for (const [mode, encoder] of [['hardware', 'av1_texture_amf'], ['software', 'monky_aom_av1']]) {
  test(`Main Manual ${mode} AV1 rejects unsupported discovery and source admission without substitution`, async t => {
    const f = fixture(t, { encoder: 'obs_x264', compiledEncoders: [encoder, 'obs_x264'] });
    const selection = { encodingStrategy: 'manual', encodingMode: mode, codec: 'av1' };
    const result = await f.invoke({ action: 'probe-encoding', probeId: randomUUID(), video, ...selection });
    assert.equal(result.availability.selection, null);
    assert.equal(result.availability.fallback, false);
    await f.join();
    await assert.rejects(f.addSource('unavailable-manual', selection));
    // Hardware admission reuses the "unsupported" discovery just proved for the same request; software
    // admission skips the hardware inspection Settings asks for, so it is a different request.
    assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), mode === 'hardware' ? [encoder] : [encoder, encoder]);
    assert.equal(f.probes.length, 0, 'No selected-source preflight may follow an unavailable exact selection.');
    assert.equal(f.endpoints.length, 0);
    assert.equal((await f.command({ action: 'stats' })).publishers.length, 0);
    assert.equal(f.removedDirectories.length, f.encodingProbes.length);
  });
}

test('Main persists the retired AV1 failure while independently proving H264 hardware for discovery and sharing', async t => {
  const failure = Object.assign(new Error('AMF AV1 source-free probe; CreateComponent(AV1) status=1'),
    { code: 'ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE' });
  const f = fixture(t, {
    compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'],
    encodingProbe: options => { if (options.encoder === 'av1_texture_amf') throw failure; },
  });
  const discovery = await f.invoke({ action: 'probe-encoding', probeId: randomUUID(),
    video, encodingStrategy: 'automatic', encodingMode: 'hardware', codec: 'auto' });
  assert.equal(discovery.availability.selection.encoder, 'h264_texture_amf');
  assert.equal(discovery.availability.fallback, false);
  assert.equal(f.probes.length, 0);
  const diagnostic = f.logs.find(entry => entry.message === 'Native screen encoder-candidate failed');
  assert.equal(diagnostic.level, 'INFO', 'A GPU without AV1 is an expected discovery result, not an error.');
  assert.ok(diagnostic.data.nativeCodes.includes(failure.code));
  assert.equal(diagnostic.data.retirementConfirmed, true);
  assert.equal(diagnostic.data.continuingHardwareDiscovery, true);
  const ready = f.logs.find(entry => entry.message === 'Native screen encoder-candidate-ready');
  assert.equal(ready.data.encoder, 'h264_texture_amf');
  assert.equal(ready.data.adapterIndex, 0);
  assert.equal(ready.data.vendorId, 0x1002);
  assert.equal(ready.data.sourceCaptured, false);
  assert.equal(ready.data.retirementConfirmed, true);
  await f.join();
  const added = await f.addSource();
  assert.equal(added.source.codec, 'h264');
  assert.equal(added.encoding.selection.mode, 'hardware');
  assert.equal(f.probes[0].options.encoder, 'h264_texture_amf');
  assert.equal(f.encodingProbes.some(probe => probe.encoder === 'obs_x264'), false);
});

test('Main logs a failed Manual encoder probe as a discovery warning, not an error', async t => {
  const unavailable = Object.assign(new Error('AMF AV1 source-free probe; CreateComponent(AV1) status=1'),
    { code: 'ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE' });
  const f = fixture(t, {
    compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'],
    encodingProbe: options => { if (options.encoder === 'av1_texture_amf') throw unavailable; },
  });
  const input = { action: 'probe-encoding', probeId: randomUUID(),
    video, encodingStrategy: 'manual', encodingMode: 'hardware', codec: 'av1' };
  await assert.rejects(f.invoke(input), /AMF AV1/);
  const discovery = f.logs.filter(entry => entry.message === 'Native screen IPC failed');
  assert.deepEqual(discovery.map(entry => [entry.level, entry.data.action]), [['WARN', 'probe-encoding']]);
  assert.deepEqual(discovery[0].data.nativeCodes, ['ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE']);
  assert.equal(f.logs.some(entry => entry.level === 'ERROR'), false);
});

test('Main Automatic source admission ignores dormant manual preferences and independently rediscovers hardware', async t => {
  const f = fixture(t, { encoder: 'av1_texture_amf', compiledEncoders: ['av1_texture_amf', 'obs_x264'] });
  await f.join();
  const result = await f.addSource('automatic-av1', {
    encodingStrategy: 'automatic', encodingMode: 'software', codec: 'h264',
  });
  assert.equal(result.source.codec, 'av1');
  assert.equal(result.encoding.selection.mode, 'hardware');
  assert.equal(f.probes[0].options.encoder, 'av1_texture_amf');
  assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), ['av1_texture_amf']);
});

test('every publishing rendition and native receive endpoint retain the admitted AV1 source codec', async t => {
  const publisher = fixture(t, { encoder: 'monky_aom_av1' });
  await publisher.join(); await publisher.participants();
  const { source } = await publisher.addSource('av1-renditions', { encodingMode: 'software', codec: 'av1' });
  for (const quality of ['source', '1080p60', '720p60', '480p30']) {
    await publisher.command({ action: 'signal', signal: {
      fromSessionId: 'viewer', targetSessionId: 'publisher', publisherSessionId: 'publisher',
      channelId: publisher.config.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
      subscriptionId: randomUUID(), action: 'watch', quality, backend: 'native',
    } });
  }
  assert.ok(publisher.endpoints.length >= 4);
  for (const endpoint of publisher.endpoints) {
    assert.equal(endpoint.options.source.codec, 'av1');
    assert.equal(endpoint.options.captureEncoder, 'monky_aom_av1');
  }
  const pipelines = publisher.logs.filter(entry => entry.message === 'Native screen pipeline-create');
  assert.ok(pipelines.some(entry => entry.data.quality === '480p30'));
  for (const { data } of pipelines)
    assert.deepEqual(data.video, shared.getScreenShareProfile(source.video, data.quality, 'av1'));
  const receiver = fixture(t, { role: 'viewer' });
  receiver.source.codec = 'av1';
  await receiver.join(); await receiver.participants(); await receiver.watch();
  await receiver.accepted(receiver.sent.find(event => event.type === 'signal' && event.signal.action === 'watch').signal);
  assert.equal(receiver.endpoints[0].options.source.codec, 'av1');
});

for (const [encoder, mode] of [['av1_texture_amf', 'hardware'], ['monky_aom_av1', 'software']]) {
  test(`main aligns ${mode} AV1 source-free probes, selected-source probes and source announcements identically`, async t => {
    const f = fixture(t, { encoder });
    const requested = { width: 852, height: 480, fps: 30, maxBitrateKbps: 1500 };
    await f.invoke({ action: 'probe-encoding', probeId: randomUUID(), video: requested, codec: 'av1',
      encodingMode: mode, encodingStrategy: 'manual' });
    await f.join();
    const result = await f.addSource('aligned', { video: requested, encodingMode: mode, codec: 'av1' });
    assert.equal(f.encodingProbes.length, mode === 'hardware' ? 1 : 2, 'Hardware admission reuses the proven discovery.');
    assert.ok(f.encodingProbes.every(probe => probe.video.width === 848));
    assert.equal(f.probes[0].options.video.width, 848);
    assert.deepEqual(result.source.video, { ...requested, width: 848 });
    assert.equal(requested.width, 852, 'Admission does not mutate the caller preference.');
  });
}

test('automatic candidate probing aligns AV1 but keeps the original H264 width when AV1 is unsupported', async t => {
  const f = fixture(t, { compiledEncoders: ['av1_texture_amf', 'h264_texture_amf'] });
  await f.join();
  const result = await f.addSource('auto-alignment', { video: { ...video, width: 852 }, codec: 'auto' });
  assert.deepEqual(f.encodingProbes.map(probe => [probe.encoder, probe.video.width]),
    [['av1_texture_amf', 848], ['h264_texture_amf', 852]]);
  assert.equal(f.probes[0].options.video.width, 852);
  assert.equal(result.source.video.width, 852);
  assert.equal(result.source.codec, 'h264');
});

test('explicit quality replacement realigns the new codec before retiring and announcing its source', async t => {
  const f = fixture(t, { encoder: 'monky_aom_av1', compiledEncoders: ['obs_x264', 'monky_aom_av1'],
    encodingProbe: async () => {} });
  const requested = { ...video, width: 852 };
  await f.join();
  const original = await f.addSource('reconfigured', { video: requested, codec: 'h264', encodingMode: 'software' });
  const replacement = await f.addSource('reconfigured', { video: requested, codec: 'av1', encodingMode: 'software',
    replacesSourceInstanceId: original.source.instanceId });
  assert.deepEqual(f.probes.map(probe => probe.options.video.width), [852, 848]);
  assert.equal(original.source.video.width, 852);
  assert.equal(replacement.source.video.width, 848);
  assert.equal(replacement.source.codec, 'av1');
  assert.notEqual(original.source.instanceId, replacement.source.instanceId);
});

test('main refuses untrusted encoder selection and preserves real initialization errors without fallback', async t => {
  const f = fixture(t, { compiledEncoders: ['obs_nvenc_av1_tex', 'obs_x264'],
    encodingProbe: async () => { throw Object.assign(new Error('Driver failed'), { code: 'ERR_DRIVER_FAILED' }); } });
  await f.join();
  for (const change of [{ encodingMode: 'browser' }, { codec: 'vp8' }, { captureEncoder: 'obs_x264' }])
    await assert.rejects(f.addSource('invalid', change));
  assert.equal(f.encodingProbes.length, 0);
  await assert.rejects(f.addSource('valid', { encodingMode: 'hardware', codec: 'auto' }), /Driver failed/);
  assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), ['obs_nvenc_av1_tex']);
  assert.equal(f.probes.length + f.endpoints.length, 0);
});

test('closing encoder discovery aborts only its owned request and awaits native retirement', async t => {
  const started = deferred();
  const f = fixture(t, { encodingProbe: async (_options, signal) => {
    started.resolve();
    await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  const probeId = randomUUID();
  const pending = f.invoke({ action: 'probe-encoding', probeId, video, codec: 'h264', encodingMode: 'hardware' });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await started.promise;
  await f.invoke({ action: 'cancel-encoding-probe', probeId });
  await rejected;
  assert.equal(f.removedDirectories.length, 1);
  assert.equal(f.probes.length + f.endpoints.length, 0);
});

test('remembered discoveries expire, follow display changes, ignore dormant fields and never keep a driver error', () => {
  const { ScreenEncodingCache, isScreenEncoderFailure } = encodingCache;
  let now = 0;
  const cache = new ScreenEncodingCache(1000, () => now);
  const request = { video, mode: 'software', codec: 'h264', strategy: 'automatic', inspectHardware: false };
  const proven = { selection: { mode: 'hardware', codec: 'h264', encoder: 'h264_texture_amf' },
    hardware: { available: true, reason: null }, fallback: false };
  cache.set(request, 1, proven);
  const reused = cache.get({ ...request, mode: 'hardware', codec: 'auto', inspectHardware: true }, 1);
  assert.deepEqual(reused, proven, 'Automatic discovery ignores the dormant manual fields.');
  assert.equal(cache.isRemembered(reused), true);
  assert.equal(cache.isRemembered(proven), false);
  reused.selection.encoder = 'obs_x264';
  assert.equal(cache.get(request, 1).selection.encoder, 'h264_texture_amf', 'Callers cannot change what is remembered.');
  assert.equal(cache.get({ ...request, video: { ...video, fps: 60 } }, 1), null);
  assert.equal(cache.get(request, 2), null, 'A display change forgets it.');
  assert.equal(cache.get(request, 1), null);
  cache.set(request, 1, proven);
  now = 999;
  assert.ok(cache.get(request, 1));
  now = 1000;
  assert.equal(cache.get(request, 1), null, 'It expires.');
  const manual = { video, mode: 'software', codec: 'h264', strategy: 'manual', inspectHardware: true };
  cache.set(manual, 1, { selection: { mode: 'software', codec: 'h264', encoder: 'obs_x264' },
    hardware: { available: false, reason: 'Driver failed.', error: true }, fallback: false });
  assert.equal(cache.get(manual, 1), null, 'A hardware driver error reported beside software is never kept.');
  cache.set(manual, 1, { selection: null, hardware: { available: false, reason: 'unsupported' }, fallback: false,
    reason: 'The selected software encoder is unsupported.' });
  assert.equal(cache.get(manual, 1).selection, null, 'A positive "unsupported" is kept.');
  assert.equal(cache.get({ ...manual, inspectHardware: false }, 1), null, 'Skipping the hardware inspection is another request.');
  const fallback = { selection: { mode: 'hardware', codec: 'h264', encoder: 'obs_nvenc_h264_tex' },
    hardware: { available: true, reason: null }, fallback: false };
  const failure = (code, message) => Object.assign(new Error(message), { code });
  cache.set(request, 1, fallback, [failure('ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE', 'Cannot load system AMF runtime; win32=126'),
    failure('ERR_SCREEN_CAPTURE_NVENC_UNAVAILABLE', 'NVENC nvEncOpenEncodeSessionEx status=4(NV_ENC_ERR_INVALID_DEVICE)')]);
  assert.equal(cache.get(request, 1).selection.encoder, 'obs_nvenc_h264_tex',
    'A choice made past encoders their vendor refused is kept.');
  cache.set(request, 1, fallback, [failure('ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE', 'Cannot load system AMF runtime; win32=126'),
    failure('ERR_SCREEN_CAPTURE_ENCODER_INITIALIZATION', 'AMF AV1 initialization failed.')]);
  assert.equal(cache.get(request, 1), null,
    'A choice made past an encoder that failed to initialize is not kept, and it replaces the earlier one.');
  cache.set(request, 1, proven);
  cache.forget({ ...request, mode: 'hardware', codec: 'av1', inspectHardware: true });
  assert.equal(cache.get(request, 1), null, 'Forgetting a request also ignores its dormant fields.');
  cache.clear();
  assert.equal(cache.get(manual, 1), null);
  assert.equal(isScreenEncoderFailure(new AggregateError([new Error('Retirement detail')], 'Capture failed',
    { cause: Object.assign(new Error('NVENC'), { code: 'ERR_SCREEN_CAPTURE_NVENC_UNAVAILABLE' }) })), true);
  assert.equal(isScreenEncoderFailure(Object.assign(new Error('Gone'), { code: 'ERR_SCREEN_CAPTURE_SOURCE_LOST' })), false);
});

test('Settings discovery, a share and its quality change prove the encoder once, and each still probes the source', async t => {
  const f = fixture(t, { compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'] });
  const discovery = await f.invoke({ action: 'probe-encoding', probeId: randomUUID(), video, codec: 'auto', encodingMode: 'hardware' });
  assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), ['av1_texture_amf', 'h264_texture_amf']);
  await f.join();
  const first = await f.addSource();
  const changed = await f.addSource(f.source.shareId, { replacesSourceInstanceId: first.source.instanceId });
  assert.equal(f.encodingProbes.length, 2, 'No candidate encoder process starts again.');
  assert.deepEqual(f.probes.map(probe => probe.options.encoder), ['h264_texture_amf', 'h264_texture_amf'],
    'The selected source is still probed with the remembered encoder before each announcement.');
  assert.deepEqual(first.encoding, discovery.availability);
  assert.deepEqual(changed.encoding, discovery.availability);
  assert.equal(f.logs.filter(entry => entry.message === 'Native screen encoder-discovery-reused').length, 2);
});

test('an encoder failing while capturing, a display change and a retired document make admissions discover encoders again', async t => {
  const f = fixture(t, { compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'] });
  const admit = async () => {
    const { source } = await f.addSource();
    await f.command({ action: 'source-remove', shareId: source.shareId });
  };
  await f.join();
  await admit();
  await admit();
  assert.equal(f.encodingProbes.length, 2, 'The second share reused the first discovery.');
  const { source } = await f.addSource();
  await f.command({ action: 'preview-start', shareId: source.shareId,
    sourceInstanceId: source.instanceId, presentationId: randomUUID() });
  f.endpoints[0].options.onError(Object.assign(new Error('AMF stopped encoding.'),
    { code: 'ERR_SCREEN_CAPTURE_ENCODER_INITIALIZATION' }));
  await tick(); await tick();
  await f.command({ action: 'source-remove', shareId: source.shareId });
  await admit();
  assert.equal(f.encodingProbes.length, 4, 'An encoder that failed while capturing is discovered again.');
  f.replaceMonitor(structuredClone(monitorTarget));
  await admit();
  assert.equal(f.encodingProbes.length, 6, 'A display change can add or remove an adapter.');
  await admit();
  assert.equal(f.encodingProbes.length, 6);
  f.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  await tick(); await tick();
  // The retired document's call is gone; the new document joins its own.
  f.config.callId = randomUUID();
  await f.join();
  await admit();
  assert.equal(f.encodingProbes.length, 8, 'A retired document forgets remembered discoveries.');
});

test('a verification the user asks for in Settings probes again and replaces what shares remember', async t => {
  let av1 = false;
  const f = fixture(t, { compiledEncoders: ['av1_texture_amf', 'obs_x264'], encodingProbe: async () => {
    if (!av1) throw Object.assign(new Error('AV1 is unsupported by this adapter.'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED' });
  } });
  const manual = { encodingStrategy: 'manual', encodingMode: 'hardware', codec: 'av1' };
  const verify = () => f.invoke({ action: 'probe-encoding', probeId: randomUUID(), video, ...manual });
  assert.equal((await verify()).availability.selection, null);
  await f.join();
  await assert.rejects(f.addSource(f.source.shareId, manual), /AV1 is unsupported/);
  assert.equal(f.encodingProbes.length, 1, 'Sharing reuses the "unsupported" just proved.');
  // A driver with AV1 is installed, and no display event follows.
  av1 = true;
  assert.equal((await verify()).availability.selection.encoder, 'av1_texture_amf');
  assert.equal(f.encodingProbes.length, 2, 'The verification probed again instead of answering from memory.');
  const { source } = await f.addSource(f.source.shareId, manual);
  assert.equal(source.codec, 'av1');
  assert.equal(f.encodingProbes.length, 2, 'Sharing reuses what the verification proved.');
  assert.deepEqual(f.probes.map(probe => probe.options.encoder), ['av1_texture_amf'], 'The selected source is still probed.');
});

test('Automatic remembers no fallback past an encoder that failed to initialize, so the next share tries AV1 again', async t => {
  let failure = Object.assign(new Error('AMF AV1 initialization failed.'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_INITIALIZATION' });
  const f = fixture(t, { compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'], encodingProbe: async options => {
    if (options.encoder === 'av1_texture_amf' && failure) throw failure;
  } });
  const admit = async () => {
    const { source } = await f.addSource();
    await f.command({ action: 'source-remove', shareId: source.shareId });
    return source.codec;
  };
  await f.join();
  assert.equal(await admit(), 'h264');
  failure = null;
  assert.equal(await admit(), 'av1', 'H264 was not remembered past an AV1 failure that may pass.');
  assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), ['av1_texture_amf', 'h264_texture_amf', 'av1_texture_amf']);
  assert.equal(await admit(), 'av1');
  assert.equal(f.encodingProbes.length, 3, 'The proven AV1 is remembered.');
});

for (const [machine, refusal, discovered] of [
  ['an NVIDIA without AV1', encoder => encoder.endsWith('_amf')
    ? ['ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE', 'Cannot load system AMF runtime; win32=126']
    : encoder === 'obs_nvenc_av1_tex' ? ['ERR_SCREEN_CAPTURE_ENCODER_UNSUPPORTED', 'NVENC lacks AV1'] : null,
  ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf', 'obs_nvenc_h264_tex']],
  ['a Vega beside a GTX', encoder => encoder === 'av1_texture_amf'
    ? ['ERR_SCREEN_CAPTURE_AMF_UNAVAILABLE', 'AMF AV1 source-free probe; CreateComponent(AV1) status=1']
    : encoder.startsWith('obs_nvenc') ? ['ERR_SCREEN_CAPTURE_NVENC_UNAVAILABLE',
      'NVENC nvEncOpenEncodeSessionEx status=4(NV_ENC_ERR_INVALID_DEVICE)'] : null,
  ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf']],
]) {
  test(`Automatic remembers the encoder chosen past encoders their vendor refused, as on ${machine}`, async t => {
    const f = fixture(t, {
      compiledEncoders: ['av1_texture_amf', 'obs_nvenc_av1_tex', 'h264_texture_amf', 'obs_nvenc_h264_tex', 'obs_x264'],
      encodingProbe: async options => {
        const refused = refusal(options.encoder);
        if (refused) throw Object.assign(new Error(refused[1]), { code: refused[0] });
      },
    });
    await f.join();
    for (let share = 0; share < 2; share++) {
      const { source } = await f.addSource();
      await f.command({ action: 'source-remove', shareId: source.shareId });
    }
    assert.deepEqual(f.encodingProbes.map(probe => probe.encoder), discovered, 'The second share reused the discovery.');
    assert.deepEqual(f.probes.map(probe => probe.options.encoder), [discovered.at(-1), discovered.at(-1)]);
  });
}

test('a remembered encoder that fails with the selected source is discovered again once, then forgotten', async t => {
  const f = fixture(t, { compiledEncoders: ['av1_texture_amf', 'h264_texture_amf', 'obs_x264'] });
  await f.invoke({ action: 'probe-encoding', probeId: randomUUID(), video, codec: 'auto', encodingMode: 'hardware' });
  await f.join();
  const failure = Object.assign(new Error('AMF H264 refused the selected source.'), { code: 'ERR_SCREEN_CAPTURE_ENCODER_INITIALIZATION' });
  f.setProbeFailure(failure);
  await assert.rejects(f.addSource(), error => error.cause === failure);
  assert.equal(f.encodingProbes.length, 4, 'Exactly one fresh discovery follows the remembered choice.');
  assert.equal(f.probes.length, 2, 'Each choice was probed with the source once, each retired before the next.');
  assert.ok(f.probes.every(probe => probe.closed));
  f.setProbeFailure(null);
  await f.addSource();
  assert.equal(f.encodingProbes.length, 6, 'A choice that failed with the real source is not remembered.');
  assert.equal(f.probes.length, 3);
});
