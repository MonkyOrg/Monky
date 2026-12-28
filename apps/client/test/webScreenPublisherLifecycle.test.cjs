'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const shared = require('@monky/shared');
const { randomUUID } = require('node:crypto');

const root = path.resolve(__dirname, '..', '..', '..', 'packages', 'client-core', 'src', 'voice', 'screen');
const filename = path.join(root, 'webScreenPublisher.ts');
const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const moduleExports = { exports: {} };
const context = () => ({
  console, DOMException, crypto, AbortController,
  setInterval: (...args) => setInterval(...args), clearInterval: (...args) => clearInterval(...args),
});
vm.runInNewContext(`(function(exports,require,module){${code}\n})`, context())(moduleExports.exports,
  request => request === '@monky/shared' ? shared : {}, moduleExports);
const { WebScreenPublisher } = moduleExports.exports;

function fixture() {
  const notice = Promise.withResolvers(), signals = [];
  const source = { shareId: 'browser', instanceId: randomUUID() };
  const publisher = new WebScreenPublisher({
    call: { sessionId: 'host', channelId: 'room' }, source,
    signal: value => { signals.push(value); return notice.promise; },
  });
  const track = () => ({ readyState: 'live', stop() { this.readyState = 'ended'; } });
  const video = track(), audio = track();
  publisher.pipelines.set('source', {
    id: randomUUID(), key: 'source', video, audio, viewers: new Map(), ready: Promise.resolve(), closing: null, sfu: null,
    geometry: new AbortController(),
  });
  publisher.viewers.set('viewer', {
    sessionId: 'viewer', subscriptionId: randomUUID(), quality: 'source', backend: 'browser', generation: 1,
    peer: null, pipeline: null, retirement: null, retiring: false, setup: null,
  });
  return { publisher, video, audio, notice, signals, track };
}

test('publisher stops cloned video/audio synchronously before a slow close ACK, and close is idempotent', async () => {
  const f = fixture();
  const closing = f.publisher.close();
  assert.equal(f.video.readyState, 'ended');
  assert.equal(f.audio.readyState, 'ended');
  assert.equal(f.publisher.close(), closing);
  assert.equal(f.signals.length, 1);
  assert.equal(f.signals[0].action, 'closed');
  f.notice.resolve(); await closing;
  assert.equal(f.publisher.pipelines.size, 0);
  assert.equal(f.publisher.viewers.size, 0);
});

test('publisher normal server withdrawal stops media without sending an unavailable notice', async () => {
  const f = fixture();
  await f.publisher.close('source-unavailable', false);
  assert.equal(f.video.readyState, 'ended');
  assert.equal(f.audio.readyState, 'ended');
  assert.deepEqual(f.signals, []);
  assert.equal(f.publisher.pipelines.size, 0);
});

test('publisher teardown also retires a rendition whose asynchronous setup finishes after close', async () => {
  const f = fixture(), pending = Promise.withResolvers();
  const late = f.track();
  f.publisher.pending.add(pending.promise.then(() => {
    f.publisher.pipelines.set('late', {
      id: randomUUID(), key: 'late', video: late, audio: null,
      viewers: new Map(), ready: Promise.resolve(), closing: null, sfu: null, geometry: new AbortController(),
    });
  }));
  const closing = f.publisher.close('source-unavailable', false);
  assert.equal(f.video.readyState, 'ended');
  pending.resolve(); await closing;
  assert.equal(late.readyState, 'ended');
  assert.equal(f.publisher.pipelines.size, 0);
});

const compile = (file, imports) => {
  const source = path.join(root, file);
  const output = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(`(function(exports,require,module){${output}\n})`, context())(module.exports,
    request => request === '@monky/shared' ? shared : imports(request), module);
  return module.exports;
};

/** A publisher whose connections are spies, sharing a capture that keeps `size` after `applyConstraints`. */
function scaledFixture(mode, size, constraints = Promise.resolve(), {
  quality = 'source', video = { width: 328, height: 720, fps: 30, maxBitrateKbps: 2500 }, copiesCapture,
} = {}) {
  const peers = [], renditions = [], applied = [], rescaled = [], captureConstrained = [];
  let cloned = 0;
  const capture = { size };
  const profile = compile('browserScreenProfile.ts', () => ({}));
  const geometry = compile('renditionGeometry.ts', () => ({}));
  const { WebScreenPublisher: Publisher } = compile('webScreenPublisher.ts', request => {
    if (request === './browserScreenProfile') return profile;
    if (request === './renditionGeometry') return geometry;
    if (request === './browserScreenPeer') return { BrowserScreenPeer: class {
      constructor(options) { peers.push(options); }
      setScaleResolutionDownBy(scale) { rescaled.push(scale); return Promise.resolve(); }
    } };
    if (request === './screenP2pPublisherPeer') return { ScreenP2pPublisherPeer: class { start() {} close() { return Promise.resolve(); } } };
    if (request === './webScreenSfuRendition') return { WebScreenSfuRendition: class {
      constructor(options) { renditions.push(options); this.ready = Promise.resolve(); }
      close() { return Promise.resolve(); }
    } };
    return {};
  });
  const copy = {
    readyState: 'live', getSettings: () => capture.size,
    applyConstraints: value => { applied.push(value); return constraints; },
    stop() { this.readyState = 'ended'; },
  };
  const source = {
    shareId: 'browser', instanceId: randomUUID(), audio: false, codec: 'h264', video,
  };
  const captureVideo = {
    clone: () => { cloned++; return copy; }, getSettings: () => capture.size, readyState: 'live',
    applyConstraints: value => { captureConstrained.push(value); return Promise.resolve(); },
    stop() { this.readyState = 'ended'; },
  };
  const publisher = new Publisher({
    call: { sessionId: 'host', channelId: 'room', mode, iceServers: [] }, source, format: 'compatible',
    capture: { video: captureVideo, audioTrack: null, ended: false }, copiesCapture,
    audioBitrateKbps: 128,
    signal: () => Promise.resolve(), rpc: () => Promise.resolve(), onError: error => { throw error; },
  });
  const watch = () => publisher.receive({
    action: 'watch', fromSessionId: 'viewer', targetSessionId: 'host', publisherSessionId: 'host', channelId: 'room',
    shareId: source.shareId, sourceInstanceId: source.instanceId, subscriptionId: randomUUID(), quality, backend: 'browser',
  });
  return { publisher, peers, renditions, watch, capture, applied, rescaled, captureVideo, captureConstrained, cloned: () => cloned };
}

test('a phone, which cannot copy its capture, sends the capture itself scaled by each encoder, and keeps it when a rendition retires', async () => {
  // An upright phone shared at 576x1280 and watched at 480p: its rendition is 480x852, long side to long side.
  const options = { copiesCapture: false, quality: '480p30', video: { width: 576, height: 1280, fps: 30, maxBitrateKbps: 2500 } };
  for (const mode of ['p2p', 'sfu']) {
    const f = scaledFixture(mode, { width: 1080, height: 2400 }, undefined, options);
    try {
      await f.watch();
      const sent = mode === 'p2p' ? f.peers[0] : f.renditions[0];
      assert.equal(sent.video, f.captureVideo, `${mode}: the rendition sends the capture`);
      assert.equal(sent.scaleResolutionDownBy, 2400 / 852, `${mode}: its encoder shrinks it to the rendition`);
      assert.equal(f.cloned(), 0);
      assert.deepEqual(f.captureConstrained, [], `${mode}: the capture keeps its size for every other rendition`);
    } finally { await f.publisher.close('source-unavailable', false); }
    assert.equal(f.captureVideo.readyState, 'live', `${mode}: the capture belongs to the share, not the rendition`);
  }
});

test('an upright iPhone watched at a lower quality keeps the quality long side to long side, in P2P and on the SFU', async () => {
  // Shared at 480p, an iPhone announces 388x852; its 480p rendition is 388x480 to every peer.
  const options = { quality: '480p30', video: { width: 388, height: 852, fps: 30, maxBitrateKbps: 1500 } };
  const p2p = scaledFixture('p2p', { width: 1206, height: 2622 }, undefined, options);
  await p2p.watch();
  // Inside 388x480 as drawn the screen shrank to 220x480 on the desktop.
  assert.equal(p2p.peers[0].scaleResolutionDownBy, 1206 / 388);
  assert.deepEqual(plain(p2p.applied.at(-1)), { width: { ideal: 388, max: 388 }, height: { ideal: 852, max: 852 }, frameRate: { max: 30 } });
  await p2p.publisher.close('source-unavailable', false);

  const sfu = scaledFixture('sfu', { width: 1206, height: 2622 }, undefined, options);
  await sfu.watch();
  assert.equal(sfu.renditions[0].scaleResolutionDownBy, 1206 / 388);
  assert.deepEqual(plain(sfu.renditions[0].rendition.video), { width: 388, height: 480, fps: 30, maxBitrateKbps: 1500 },
    'the server and older peers still know the rendition by its profile');
  await sfu.publisher.close('source-unavailable', false);

  // A landscape screen's rendition is the profile itself.
  const wide = scaledFixture('p2p', { width: 2560, height: 1440 }, undefined,
    { quality: '480p30', video: { width: 1280, height: 720, fps: 30, maxBitrateKbps: 2500 } });
  await wide.watch();
  assert.equal(wide.peers[0].scaleResolutionDownBy, 2560 / 852);
  await wide.publisher.close('source-unavailable', false);
});

test('an iPhone capture Safari keeps whole is scaled by the encoder to the rendition, in P2P and on the SFU', async () => {
  // Safari ignores applyConstraints on the copy of a 1206x2622 portrait screen; at that size its encoder emitted no frame.
  const p2p = scaledFixture('p2p', { width: 1206, height: 2622 });
  await p2p.watch();
  assert.equal(p2p.peers.length, 1);
  assert.equal(p2p.peers[0].scaleResolutionDownBy, 1206 / 328);
  await p2p.publisher.close('source-unavailable', false);

  const constraints = Promise.withResolvers();
  const sfu = scaledFixture('sfu', { width: 1206, height: 2622 }, constraints.promise);
  const watching = sfu.watch();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sfu.renditions.length, 0, 'the producer waits for the copy to settle its size');
  constraints.resolve();
  await watching;
  assert.equal(sfu.renditions.length, 1);
  assert.equal(sfu.renditions[0].scaleResolutionDownBy, 1206 / 328);
  await sfu.publisher.close('source-unavailable', false);
});

test('a copy the browser already resized to its rendition is sent as it is', async () => {
  const f = scaledFixture('p2p', { width: 328, height: 720 });
  await f.watch();
  assert.equal(f.peers[0].scaleResolutionDownBy, 1);
  await f.publisher.close('source-unavailable', false);
});

const plain = value => JSON.parse(JSON.stringify(value));

test('a capture that turns or changes shape refits its rendition and the encoder of every viewer', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = scaledFixture('p2p', { width: 1206, height: 2622 });
  await f.watch();
  assert.deepEqual(plain(f.applied.at(-1)), { width: { ideal: 328, max: 328 }, height: { ideal: 720, max: 720 }, frameRate: { max: 30 } });
  // Turned sideways, the copy is held in the same rendition turned with it, never cropped to an upright frame.
  f.capture.size = { width: 2622, height: 1206 };
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(f.applied.at(-1)), { width: { ideal: 720, max: 720 }, height: { ideal: 328, max: 328 }, frameRate: { max: 30 } });
  assert.deepEqual(plain(f.rescaled), [], 'the same pixels turned need no other scale');
  // A copy Safari keeps whole in a new shape is shrunk again by the encoder.
  f.capture.size = { width: 2000, height: 2000 };
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(f.rescaled), [2000 / 328]);
  await f.publisher.close('source-unavailable', false);
  const settled = f.applied.length;
  f.capture.size = { width: 1206, height: 2622 };
  t.mock.timers.tick(1000);
  assert.equal(f.applied.length, settled, 'a retired rendition stops following its capture');
});

test('on the SFU, the screen video passes through the declaring transform from its creation, until the rendition retires', async () => {
  const { MessageType } = shared;
  const sender = { getParameters: () => ({ encodings: [{}] }), setParameters: () => Promise.resolve() };
  const declared = [], released = [];
  let declaredWhenCreated = null;
  const { WebScreenSfuRendition } = compile('webScreenSfuRendition.ts', request => {
    if (request === './browserScreenProfile') return { isScreenCodec: () => true };
    if (request === './screenSdp') return { VIDEO_ORIENTATION_EXTENSION: 'urn:3gpp:video-orientation' };
    if (request === 'mediasoup-client') return { Device: class {
      rtpCapabilities = { codecs: [{ kind: 'video', mimeType: 'video/H264', parameters: {} }] };
      load() { return Promise.resolve(); }
      canProduce() { return true; }
      createSendTransport(options) {
        // mediasoup hands over the sender in the task that creates it; Chromium ignores a transform set later.
        return { id: options.id, on() {}, close() {}, produce: ({ onRtpSender }) => {
          onRtpSender?.(sender);
          declaredWhenCreated = [...declared];
          return Promise.resolve({ id: 'video', rtpSender: sender, close() {} });
        } };
      }
    } };
    return {};
  });
  const rpc = (method, payload) => Promise.resolve({
    [MessageType.SFU_GET_ROUTER_RTP_CAPABILITIES]: { channelId: 'room', rtpCapabilities: { codecs: [], headerExtensions: [] } },
    [MessageType.SFU_CREATE_WEBRTC_TRANSPORT]: { channelId: 'room', direction: 'send', purpose: 'screen', screenSessionId: 'pipeline',
      transportOptions: { id: 'transport', iceParameters: {}, iceCandidates: [], dtlsParameters: {} } },
    [MessageType.SFU_PRODUCER_CLOSED]: { channelId: 'room', producerId: payload.producerId },
    [MessageType.SFU_CLOSE_WEBRTC_TRANSPORT]: { channelId: 'room', transportId: payload.transportId },
  }[method]);
  const rendition = new WebScreenSfuRendition({
    channelId: 'room', shareId: 'browser', format: 'compatible', video: {}, audio: null, scaleResolutionDownBy: 1,
    rendition: { pipelineId: 'pipeline', video: { width: 588, height: 1280, fps: 30, maxBitrateKbps: 2500 } },
    audioBitrateBps: 128_000, rpc, onError: error => { throw error; },
    declareSps: value => {
      declared.push(value);
      return () => released.push(value);
    },
  });
  await rendition.ready;
  assert.deepEqual(declaredWhenCreated, [sender], 'the transform is set as the sender is created, before produce resolves');
  assert.deepEqual(declared, [sender], 'the screen video passes through the declaring transform once');
  await rendition.close();
  assert.deepEqual(released, [sender]);
});

test('on the SFU, the screen producer reaches the server declaring its profile level, not the browser default 3.1', async () => {
  const { MessageType } = shared;
  const handlers = new Map(), produced = [];
  const profile = compile('browserScreenProfile.ts', () => ({}));
  const { WebScreenSfuRendition } = compile('webScreenSfuRendition.ts', request => {
    if (request === './browserScreenProfile') return profile;
    if (request === './screenSdp') return { VIDEO_ORIENTATION_EXTENSION: 'urn:3gpp:video-orientation' };
    if (request === 'mediasoup-client') return { Device: class {
      rtpCapabilities = { codecs: [{ kind: 'video', mimeType: 'video/H264',
        parameters: { 'packetization-mode': 1, 'profile-level-id': '4d001f' } }] };
      load() { return Promise.resolve(); }
      canProduce() { return true; }
      createSendTransport(options) {
        return { id: options.id, on: (event, handler) => handlers.set(event, handler), close() {},
          produce: ({ appData }) => new Promise((resolve, reject) => handlers.get('produce')({ kind: 'video', appData, rtpParameters: {
            codecs: [{ mimeType: 'video/H264', payloadType: 102, clockRate: 90000,
              parameters: { 'packetization-mode': 1, 'profile-level-id': '4d001f', 'level-asymmetry-allowed': 1 } },
            { mimeType: 'video/rtx', payloadType: 103, clockRate: 90000, parameters: { apt: 102 } }],
          } }, ({ id }) => resolve({ id, rtpSender: null, close() {} }), reject)) };
      }
    } };
    return {};
  });
  const rpc = (method, payload) => {
    if (method === MessageType.SFU_PRODUCE) produced.push(payload.rtpParameters);
    return Promise.resolve({
      [MessageType.SFU_GET_ROUTER_RTP_CAPABILITIES]: { channelId: 'room', rtpCapabilities: { codecs: [], headerExtensions: [] } },
      [MessageType.SFU_CREATE_WEBRTC_TRANSPORT]: { channelId: 'room', direction: 'send', purpose: 'screen', screenSessionId: 'pipeline',
        transportOptions: { id: 'transport', iceParameters: {}, iceCandidates: [], dtlsParameters: {} } },
      [MessageType.SFU_PRODUCE]: { channelId: 'room', id: 'video' },
      [MessageType.SFU_PRODUCER_CLOSED]: { channelId: 'room', producerId: payload.producerId },
      [MessageType.SFU_CLOSE_WEBRTC_TRANSPORT]: { channelId: 'room', transportId: payload.transportId },
    }[method]);
  };
  const rendition = new WebScreenSfuRendition({
    channelId: 'room', shareId: 'browser', format: 'main', video: {}, audio: null, scaleResolutionDownBy: 1,
    rendition: { pipelineId: 'pipeline', video: { width: 1920, height: 1080, fps: 30, maxBitrateKbps: 6000 } },
    audioBitrateBps: 128_000, rpc, onError: error => { throw error; },
  });
  await rendition.ready;
  assert.deepEqual(produced.map(parameters => parameters.codecs.map(codec => codec.parameters['profile-level-id'])),
    [['4d0033', undefined]]);
  await rendition.close();
});
