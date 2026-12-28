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
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const video = { width: 1920, height: 1080, fps: 120, maxBitrateKbps: 20000 };
const codecs = [{ mimeType: 'video/H264', clockRate: 90000,
  sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f' }];
const answer = ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 98', 'a=rtpmap:98 H264/90000',
  'a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', ''].join('\r\n');

function fixture(t, { mode = 'p2p', leader = true, audio = true, supported = true, capabilityGate, transportGate,
  sourceVideo = video, sourceCodec, availableCodecs = codecs, negotiatedAv1Level = 5, quality = 'source',
  answerSdp, consumeError, routerCodecs, deviceCodecs, consumedVideoCodec, peerCloses = 'now', mainUnderBaseline } = {}) {
  const sent = [], rpc = [], peers = [], transports = [], tracks = [], admitted = [], states = [], errors = [], probes = [], modes = [];
  const loads = [], loadOrders = [];
  const availableProducers = new Map();
  let closeFailures = 0;
  class Track {
    constructor(kind, id) { Object.assign(this, { kind, id, readyState: 'live', enabled: true }); tracks.push(this); }
    stop() { this.readyState = 'ended'; }
  }
  class Peer {
    signalingState = 'stable';
    connectionState = 'new';
    receivers = [];
    remoteGate = null;
    constructor(config) { this.config = config; peers.push(this); }
    async setRemoteDescription(value) { if (this.remoteGate) await this.remoteGate.promise; this.remoteDescription = value; }
    async createAnswer() { if (answerSdp) return { type: 'answer', sdp: answerSdp }; return { type: 'answer',
      sdp: sourceCodec === 'av1' ? answer.replace('H264/90000', 'AV1/90000')
        .replace('level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f',
          `profile=0;level-idx=${negotiatedAv1Level};tier=0`) : answer }; }
    async setLocalDescription(value) { this.localDescription = value; }
    async addIceCandidate(value) { (this.ice ??= []).push(value); }
    getReceivers() { return this.receivers; }
    getStats() { return Promise.resolve(new Map()); }
    listeners = new Set();
    addEventListener(type, listener) { if (type === 'signalingstatechange') this.listeners.add(listener); }
    removeEventListener(type, listener) { if (type === 'signalingstatechange') this.listeners.delete(listener); }
    // A browser closes at once (`now`); react-native-webrtc reports it from its native side (`later`).
    close() {
      if (peerCloses === 'now') this.closed();
      else if (peerCloses === 'later') setImmediate(() => this.closed());
    }
    closed() {
      this.signalingState = 'closed'; this.connectionState = 'closed';
      for (const listener of [...this.listeners]) listener();
    }
    track(kind, id, mid, streamIds) {
      const track = new Track(kind, id), receiver = { track };
      this.receivers.push(receiver);
      const event = { track, receiver, transceiver: { mid }, streams: streamIds.map(id => ({ id })) };
      this.ontrack?.(event);
      return event;
    }
  }
  class Consumer {
    closed = false;
    constructor(options) {
      Object.assign(this, options);
      this.track = new Track(options.kind, options.id);
      this.rtpReceiver = { track: this.track };
    }
    on() {}
    pause() { this.track.enabled = false; }
    resume() { this.track.enabled = true; }
    close() { this.closed = true; this.track.stop(); }
    getStats() { return Promise.resolve(new Map()); }
  }
  class Transport {
    closed = false;
    callbacks = new Map();
    consumers = [];
    constructor(options) { this.id = options.id; transports.push(this); }
    on(event, callback) { this.callbacks.set(event, callback); }
    async consume(options) {
      if (this.closed) throw new Error('Modeled receive transport is closed.');
      await new Promise((resolve, reject) => this.callbacks.get('connect')({ dtlsParameters: {} }, resolve, reject));
      if (this.closed) throw new Error('Modeled receive transport was closed while connecting.');
      const consumer = new Consumer(options);
      this.consumers.push(consumer);
      return consumer;
    }
    close() { this.closed = true; this.consumers.forEach(consumer => consumer.close()); }
  }
  class Device {
    rtpCapabilities = { codecs: deviceCodecs ?? [{ mimeType: 'video/H264', kind: 'video', clockRate: 90000,
      parameters: { 'profile-level-id': '4d001f', 'packetization-mode': 1 } },
    { mimeType: 'video/AV1', kind: 'video', clockRate: 90000, parameters: { profile: 0, 'level-idx': negotiatedAv1Level } }] };
    async load({ routerRtpCapabilities, preferLocalCodecsOrder }) { loads.push(routerRtpCapabilities); loadOrders.push(preferLocalCodecsOrder); }
    createRecvTransport(options) { return new Transport(options); }
  }
  const context = vm.createContext({
    console, crypto, DOMException, TextEncoder, setTimeout, clearTimeout, structuredClone,
    RTCPeerConnection: Peer, RTCRtpReceiver: { getCapabilities: () => ({ codecs: availableCodecs }) },
  });
  // The platform's decoder, as the browser's decodingInfo or the phone's codec list answers it.
  const decodes = async config => {
    probes.push(config);
    if (capabilityGate) await capabilityGate.promise;
    return supported;
  };
  const modules = new Map();
  const load = name => {
    if (name === '@monky/shared') return shared;
    if (name === 'mediasoup-client') return { Device };
    if (modules.has(name)) return modules.get(name);
    assert.match(name, /^\.\/(?:BrowserScreenP2p|BrowserScreenSfu|BrowserScreenSubscription|browserScreenCodecs|screenSdp)$/);
    const filename = path.resolve(root, name + '.ts');
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    modules.set(name, exports);
    vm.runInContext(`(function(exports, require) {${code}\n})`, context, { filename })(exports, load);
    return exports;
  };
  const source = { shareId: 'one', instanceId: randomUUID(),
    video: shared.getScreenShareProfile(sourceVideo, 'source', sourceCodec), audio,
    ...(sourceCodec ? { codec: sourceCodec } : {}) };
  const call = { callId: randomUUID(), sessionId: leader ? 'a-viewer' : 'z-viewer', channelId: 'room', mode,
    iceServers: [{ urls: ['stun:example.invalid'] }] };
  const publisherSessionId = 'm-publisher';
  const sub = new (load('./BrowserScreenSubscription').BrowserScreenSubscription)({
    call, publisherSessionId, source, quality, muted: false, decodes, mainUnderBaseline,
    send: async signal => { sent.push(shared.nativeScreenSignalSchema.parse(signal)); },
    rpc: async (method, payload) => {
      rpc.push({ method, payload });
      const channelId = call.channelId;
      switch (method) {
        case shared.MessageType.SFU_GET_ROUTER_RTP_CAPABILITIES:
          return { channelId, rtpCapabilities: routerCodecs ? { codecs: routerCodecs } : {} };
        case shared.MessageType.SFU_CREATE_WEBRTC_TRANSPORT:
          if (transportGate) await transportGate.promise;
          return { ...payload, transportOptions: { id: 'owned-recv' } };
        case shared.MessageType.SFU_GET_PRODUCERS: return { channelId, producers: [...availableProducers.values()], participants: [] };
        case shared.MessageType.SFU_CONNECT_WEBRTC_TRANSPORT: return { channelId, transportId: payload.transportId };
        case shared.MessageType.SFU_CONSUME: {
          const producer = availableProducers.get(payload.producerId);
          assert.ok(producer);
          if (consumeError && producer.kind === 'video') throw new Error(consumeError);
          return { ...producer, id: `consumer-${producer.producerId}`,
            rtpParameters: { codecs: [producer.kind === 'video' && consumedVideoCodec ? structuredClone(consumedVideoCodec) : { mimeType: producer.kind === 'audio' ? 'audio/opus'
              : sourceCodec === 'av1' ? 'video/AV1' : 'video/H264',
            ...(sourceCodec === 'av1' ? { parameters: { profile: 0, 'level-idx': negotiatedAv1Level } } : {}) }] } };
        }
        case shared.MessageType.SFU_CLOSE_WEBRTC_TRANSPORT:
          if (closeFailures-- > 0) throw new Error('The server did not acknowledge transport retirement.');
          return payload;
        default: return payload;
      }
    },
    onTrack: track => admitted.push(track),
    onCaptureMode: mode => modes.push(mode),
    onUnavailable: reason => states.push(reason),
    onError: error => errors.push(error),
  });
  t.after(() => sub.close(false));
  const signal = data => ({
    fromSessionId: publisherSessionId, targetSessionId: call.sessionId, publisherSessionId,
    channelId: call.channelId, shareId: source.shareId, sourceInstanceId: source.instanceId,
    subscriptionId: sub.subscriptionId, ...data,
  });
  const control = data => signal({ action: 'control', control: {
    protocol: 'monky-native-screen-p2p', version: audio ? 2 : 1, callId: source.instanceId,
    channelId: call.channelId, connectionId: sub.subscriptionId, generation: 1, ...data,
  } });
  const accepted = signal({ action: 'accepted', backend: 'browser', quality, generation: 1 });
  const publication = (kind, extra = {}) => control({
    type: 'publication', shareId: source.shareId, publicationId: kind === 'audio' ? 2 : 1,
    publicationVersion: 1, metadataVersion: 1, trackId: `${kind}-track`, mid: kind === 'audio' ? '1' : '0',
    streamIds: [source.instanceId], ...(audio ? { kind, syncGroup: source.instanceId } : {}), ...extra,
  });
  const producer = (kind, pipelineId = 'cb54a93e-7e32-41f2-a755-90e3d9459c94') => {
    const value = { channelId: call.channelId, producerId: `${kind}-${pipelineId}`, producerSessionId: publisherSessionId,
      kind, appData: { mediaType: kind === 'audio' ? 'screen_audio' : 'screen_video', shareId: source.shareId,
        nativeScreen: { sourceInstanceId: source.instanceId, pipelineId,
          video: shared.getScreenShareProfile(source.video, quality, source.codec) } } };
    availableProducers.set(value.producerId, value);
    return value;
  };
  async function turn(number = 1, sdp = 'modeled offer') {
    if (leader) await sub.receive(control({ type: 'negotiate', requestVersion: number }));
    else await sub.receive(control({ type: 'turn', turn: number, offererSessionId: publisherSessionId }));
    await sub.receive(control({ type: 'offer', turn: number, sdp }));
    await sub.receive(control({ type: leader ? 'turn-applied' : 'turn-done', turn: number }));
  }
  return { sub, source, call, sent, rpc, peers, transports, tracks, admitted, states, errors, probes, modes, loads, loadOrders,
    signal, control, accepted, publication, producer, turn, load,
    closeFailures: count => { closeFailures = count; },
    open: async () => { await sub.start(); await sub.receive(accepted); } };
}

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: browser AV1 reduced rendition probes and consumes the exact aligned width`, async t => {
    const f = fixture(t, { mode, sourceCodec: 'av1', quality: '480p30',
      availableCodecs: [{ mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0' }] });
    const producer = f.producer('video');
    assert.equal(producer.appData.nativeScreen.video.width, 848);
    await f.open();
    if (mode === 'p2p') await f.turn();
    else assert.equal(f.transports[0].consumers.length, 1);
    assert.equal(f.probes[0].video.width, 848);
    assert.equal(f.probes[0].video.height, 480);
    assert.deepEqual(f.states, []);
  });
  test(`${mode}: browser spectators receive the confirmed mode without renegotiating their media`, async t => {
    const f = fixture(t, { mode });
    await f.sub.start();
    const status = f.signal({ action: 'capture-mode', generation: 1, capture: { mode: 'normal', ready: true } });
    await assert.rejects(f.sub.receive(status), /another browser/);
    await f.sub.receive(f.accepted);
    const before = f.peers.length + f.transports.length;
    await assert.rejects(f.sub.receive({ ...status, generation: 2 }), /another browser/);
    await f.sub.receive({ ...status, subscriptionId: randomUUID() });
    await f.sub.receive({ ...status, capture: { mode: 'game', ready: false } });
    assert.deepEqual(f.modes, []);
    await f.sub.receive(status);
    assert.deepEqual(f.modes, ['normal']);
    assert.equal(f.peers.length + f.transports.length, before);
    f.sub.playing();
    await f.sub.close(true);
    await f.sub.receive({ ...status, capture: { mode: 'game', ready: true } });
    assert.deepEqual(f.modes, ['normal']);
  });
}

test('browser Watch qualifies actual WebRTC Main5.1 decoding before asking for any media', async t => {
  const f = fixture(t);
  assert.equal(f.peers.length, 0);
  await f.sub.start();
  assert.equal(f.probes.length, 1);
  assert.equal(f.probes[0].type, 'webrtc');
  assert.equal(f.probes[0].video.framerate, 120);
  assert.match(f.probes[0].video.contentType, /profile-level-id=4d0033/);
  assert.equal(f.sent[0].backend, 'browser');
  assert.equal(f.peers.length, 0, 'Watch does not create a browser PC before acceptance.');
  await f.sub.receive(f.accepted);
  assert.equal(f.peers.length, 1);
  await f.sub.receive(f.accepted);
  assert.equal(f.peers.length, 1);
});

test('unsupported browser decoder starts no capture request, PC or SFU transport', async t => {
  const f = fixture(t, { supported: false });
  await assert.rejects(f.sub.start(), /H.264 Main at its required level/);
  assert.deepEqual(f.states, ['unsupported']);
  assert.equal(f.sent.length + f.rpc.length + f.peers.length + f.transports.length, 0);
});

for (const [arrived, reason] of [[400, 'unsupported'], [0, 'connection-failed']]) {
  test(`a first frame that never comes with ${arrived} video packets received is ${reason} (#858)`, async t => {
    // Firefox admits AV1 in its probe, receives the screen and decodes none of it: that is its decoder, not the network.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t, { sourceCodec: 'av1', availableCodecs: [{ mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0' }] });
    await f.open();
    await f.turn();
    f.peers[0].getStats = () => Promise.resolve(new Map([['inbound', {
      type: 'inbound-rtp', kind: 'video', packetsReceived: arrived, framesDecoded: 0,
    }]]));
    t.mock.timers.tick(30000);
    for (let i = 0; i < 5 && !f.states.length; i++) await tick();
    assert.deepEqual(f.states, [reason]);
  });
}

for (const [fps, level] of [[30, '0033'], [60, '0034'], [120, '003c']]) {
  test(`4K${fps} browser probe and receive extension agree on level ${level}`, async t => {
    const f = fixture(t, { sourceVideo: { width: 3840, height: 2160, fps, maxBitrateKbps: 80000 } });
    await f.open();
    assert.match(f.probes[0].video.contentType, new RegExp(`profile-level-id=4d${level}`));
    assert.equal(f.probes[0].video.width, 3840);
    assert.equal(f.probes[0].video.height, 2160);
    assert.equal(f.probes[0].video.bitrate, 80000000);
    await f.turn();
    const answer = f.sent.find(message => message.action === 'control' && message.control.type === 'answer');
    assert.ok(answer.control.sdp.includes(`profile-level-id=4d001f;max-recv-level=${level}`));
    assert.deepEqual(f.errors, []);
  });
}

test('unsupported 4K120 browser decode does not silently request a lower rendition', async t => {
  const f = fixture(t, { supported: false,
    sourceVideo: { width: 3840, height: 2160, fps: 120, maxBitrateKbps: 80000 } });
  await assert.rejects(f.sub.start(), /required level/);
  assert.equal(f.sent.length + f.rpc.length + f.peers.length + f.transports.length, 0);
  assert.deepEqual(f.states, ['unsupported']);
});

test('Stop cancels pending codec discovery without waiting for the capability service or sending a late Watch', async t => {
  const gate = deferred(), f = fixture(t, { capabilityGate: gate });
  const starting = assert.rejects(f.sub.start(), { name: 'AbortError' });
  await f.sub.close(true);
  await starting;
  gate.resolve();
  await tick();
  assert.equal(f.sent.length + f.rpc.length + f.peers.length, 0);
});

test('accepted browser media cannot change backend, quality, source or generation', async t => {
  const f = fixture(t);
  await f.sub.start();
  await assert.rejects(f.sub.receive({ ...f.accepted, backend: 'native' }), /requested/);
  await assert.rejects(f.sub.receive({ ...f.accepted, quality: '480p30' }), /requested/);
  await assert.rejects(f.sub.receive({ ...f.accepted, sourceInstanceId: randomUUID() }), /escaped/);
  assert.equal(f.peers.length, 0);
  await f.sub.receive(f.accepted);
  await assert.rejects(f.sub.receive({ ...f.accepted, generation: 2 }), /requested/);
});

for (const leader of [true, false]) test(`receive-only browser negotiates ordered publisher offers when leader=${leader}`, async t => {
  const f = fixture(t, { leader });
  await f.open();
  await f.turn();
  const answer = f.sent.find(message => message.action === 'control' && message.control.type === 'answer');
  assert.ok(answer);
  assert.match(answer.control.sdp, /profile-level-id=4d001f;max-recv-level=0033/);
  assert.match(answer.control.sdp, /useinbandfec=1;stereo=1/);
  assert.equal(f.sent.some(message => message.action === 'control' && message.control.type === 'offer'), false);
  await f.turn(2);
  assert.deepEqual(f.errors, []);
});

test('tracks are quarantined until publisher, source, MID, track and stream metadata match', async t => {
  const f = fixture(t);
  await f.open();
  const event = f.peers[0].track('video', 'video-track', '0', [f.source.instanceId]);
  assert.equal(event.track.enabled, false);
  await f.sub.receive(f.publication('video', { mid: '9' }));
  assert.equal(f.admitted.length, 0);
  await f.sub.receive(f.publication('video', { mid: '0', metadataVersion: 2 }));
  assert.equal(f.admitted[0], event.track);
  assert.equal(event.track.enabled, true);
});

test('audio subscriptions remain tied to the exact current video Watch across mute and metadata changes', async t => {
  const f = fixture(t);
  await f.open();
  await f.sub.receive(f.publication('video'));
  await f.sub.receive(f.publication('audio'));
  await f.sub.setMuted(true);
  await f.sub.receive(f.publication('video', { metadataVersion: 2 }));
  await f.sub.setMuted(false);
  let video;
  for (const signal of f.sent) {
    const control = signal.action === 'control' ? signal.control : null;
    if (control?.type !== 'watch') continue;
    if (control.kind === 'video') video = control;
    else {
      assert.equal(control.video.revision, video.revision);
      assert.equal(control.video.metadataVersion, video.metadataVersion);
      assert.equal(control.video.subscriptionId, video.subscriptionId);
    }
  }
  assert.ok(f.sent.some(value => value.action === 'control' && value.control.kind === 'audio' && !value.control.watching));
});

test('unpublished browser media retains its high-water version and cannot be revived by late metadata', async t => {
  const f = fixture(t);
  await f.open();
  await f.sub.receive(f.publication('video'));
  await f.sub.receive(f.publication('audio'));
  const audio = f.peers[0].track('audio', 'audio-track', '1', [f.source.instanceId]).track;
  const old = f.peers[0].track('video', 'video-track', '0', [f.source.instanceId]).track;
  const watches = f.sent.filter(value => value.action === 'control' && value.control.type === 'watch').length;
  await f.sub.receive(f.control({ type: 'unpublish', kind: 'video', shareId: f.source.shareId,
    publicationId: 1, publicationVersion: 1 }));
  assert.equal(old.readyState, 'ended');
  assert.equal(audio.enabled, false);
  await f.sub.receive(f.publication('video', { metadataVersion: 99 }));
  assert.equal(f.sent.filter(value => value.action === 'control' && value.control.type === 'watch').length, watches);
  await f.sub.receive(f.publication('video', { publicationId: 3, publicationVersion: 2, trackId: 'replacement', mid: '2' }));
  const replacement = f.peers[0].track('video', 'replacement', '2', [f.source.instanceId]).track;
  assert.ok(f.admitted.includes(replacement));
  await f.sub.receive(f.control({ type: 'unpublish', kind: 'video', shareId: f.source.shareId,
    publicationId: 1, publicationVersion: 1 }));
  assert.equal(replacement.readyState, 'live');
  assert.equal(audio.enabled, true);
});

test('a received track is matched by the id its SDP announces, not the id WebKit gives it', async t => {
  const f = fixture(t);
  await f.open();
  await f.sub.receive(f.publication('video'));
  await f.sub.receive(f.publication('audio'));
  const msid = `a=msid:${f.source.instanceId}`;
  await f.turn(1, ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 98', 'a=mid:0', `${msid} video-track`,
    'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=mid:1', `${msid} audio-track`, ''].join('\r\n'));
  const video = f.peers[0].track('video', 'webkit-own-video-id', '0', [f.source.instanceId]).track;
  const audio = f.peers[0].track('audio', 'webkit-own-audio-id', '1', [f.source.instanceId]).track;
  assert.deepEqual(f.admitted, [video, audio]);
  assert.equal(video.enabled, true);
  assert.equal(audio.enabled, true);
});

test('same-version publication replays must preserve their exact track binding and media identity', async t => {
  const f = fixture(t);
  await f.open();
  await f.sub.receive(f.publication('video'));
  await assert.rejects(f.sub.receive(f.publication('video', { trackId: 'different' })), /binding without/);
  await assert.rejects(f.sub.receive(f.publication('video', { publicationId: 4 })), /changed identity/);
  await assert.rejects(f.sub.receive(f.publication('audio', { mid: '0' })), /cannot share/);
});

test('metadata revisions quarantine an admitted binding without delivering the same track twice', async t => {
  const f = fixture(t);
  await f.open();
  await f.sub.receive(f.publication('video'));
  const event = f.peers[0].track('video', 'video-track', '0', [f.source.instanceId]);
  assert.equal(f.admitted.length, 1);
  await f.sub.receive(f.publication('video', { metadataVersion: 2, mid: '9' }));
  assert.equal(event.track.enabled, false);
  await f.sub.receive(f.publication('video', { metadataVersion: 3, mid: '0' }));
  assert.equal(event.track.enabled, true);
  f.peers[0].ontrack(event);
  assert.equal(f.admitted.length, 1);
  assert.equal(event.track.enabled, true);
});

test('Stop closes the real browser boundary immediately and drains an outstanding SDP operation', async t => {
  const f = fixture(t);
  await f.open();
  await f.sub.receive(f.control({ type: 'negotiate', requestVersion: 1 }));
  const peer = f.peers[0], gate = peer.remoteGate = deferred();
  const offering = assert.rejects(f.sub.receive(f.control({ type: 'offer', turn: 1, sdp: 'pending offer' })), { name: 'AbortError' });
  await tick();
  const closing = f.sub.close(true);
  assert.equal(peer.signalingState, 'closed');
  gate.resolve();
  await offering;
  await closing;
  assert.equal(f.sent.filter(value => value.action === 'stop').length, 1);
  assert.equal(f.sent.some(value => value.action === 'control' && value.control.type === 'answer'), false);
});

test('a connection that reports its closing a moment later, as react-native-webrtc does, retires cleanly', async t => {
  const f = fixture(t, { peerCloses: 'later' });
  await f.open();
  await f.turn();
  await f.sub.close(true);
  assert.equal(f.peers[0].signalingState, 'closed');
  assert.equal(f.peers[0].listeners.size, 0);
  assert.equal(f.sent.filter(value => value.action === 'stop').length, 1);
});

test('a connection that never reports its closing fails the retirement at the bound, and a later one retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { peerCloses: 'never' });
  await f.open();
  await f.turn();
  let failure = null;
  const closing = f.sub.close(true);
  closing.catch(error => { failure = error; });
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(failure, null, 'the connection gets its bound to report the closing');
  t.mock.timers.tick(f.load('./BrowserScreenP2p').BrowserScreenP2p.CLOSE_TIMEOUT_MS);
  await assert.rejects(closing, error => error.message === 'Browser screen retirement failed.'
    && error.errors.some(reason => /retained its connection/.test(reason.message)));
  assert.equal(f.peers[0].listeners.size, 0);
  f.peers[0].closed();
  await f.sub.close(false);
  assert.equal(f.sent.filter(value => value.action === 'stop').length, 1);
});

test('SFU consumes only the requested source/profile and pairs audio with its exact video pipeline', async t => {
  const f = fixture(t, { mode: 'sfu' });
  const unrelatedAudio = f.producer('audio', 'c5a5f9f7-c7f1-461a-bb97-534f062ec94a');
  const audio = f.producer('audio'), video = f.producer('video');
  await f.sub.addProducer(unrelatedAudio);
  await f.sub.addProducer(audio);
  await f.open();
  assert.deepEqual(f.admitted.map(track => track.kind), ['video', 'audio']);
  const consumed = f.rpc.filter(value => value.method === shared.MessageType.SFU_CONSUME);
  assert.deepEqual(consumed.map(value => value.payload.producerId), [video.producerId, audio.producerId]);
  assert.equal(consumed[0].payload.rtpCapabilities.codecs[0].parameters['max-recv-level'], '0033');
  assert.equal(f.transports[0].consumers[1].codecOptions.opusStereo, true);
  await f.sub.setMuted(true);
  assert.equal(f.transports[0].consumers[1].track.enabled, false);
  await f.sub.setMuted(false);
  assert.equal(f.transports[0].consumers[1].track.enabled, true);
});

test('an SFU transport allocated after Stop is acknowledged and closed without opening a local transport', async t => {
  const gate = deferred(), f = fixture(t, { mode: 'sfu', transportGate: gate });
  await f.sub.start();
  const opening = assert.rejects(f.sub.receive(f.accepted), { name: 'AbortError' });
  await tick();
  assert.ok(f.rpc.some(value => value.method === shared.MessageType.SFU_CREATE_WEBRTC_TRANSPORT));
  const closing = f.sub.close(true);
  gate.resolve();
  await opening;
  await closing;
  assert.equal(f.transports.length, 0);
  assert.equal(f.rpc.filter(value => value.method === shared.MessageType.SFU_CLOSE_WEBRTC_TRANSPORT).length, 1);
});

test('browser SFU teardown retains failed remote obligations for Retry while retiring every local track', async t => {
  const f = fixture(t, { mode: 'sfu' });
  f.producer('video'); f.producer('audio');
  await f.open();
  f.closeFailures(1);
  await assert.rejects(f.sub.close(true), /retirement failed/);
  assert.ok(f.tracks.every(track => track.readyState === 'ended'));
  assert.ok(f.transports.every(transport => transport.closed));
  await f.sub.close(true);
  assert.equal(f.rpc.filter(value => value.method === shared.MessageType.SFU_CLOSE_WEBRTC_TRANSPORT).length, 2);
  assert.equal(f.sent.filter(value => value.action === 'stop').length, 1);
});

for (const mode of ['p2p', 'sfu']) {
  test(`${mode}: AV1 receiving probes AV1 instead of claiming H264 implies support`, async t => {
    const f = fixture(t, { mode, sourceCodec: 'av1',
      sourceVideo: { width: 852, height: 480, fps: 30, maxBitrateKbps: 1500 },
      availableCodecs: [...codecs, { mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0' }] });
    if (mode === 'sfu') f.producer('video');
    await f.open();
    assert.equal(f.probes[0].video.contentType, 'video/AV1;profile=0;level-idx=4;tier=0');
    assert.equal(f.sent[0].action, 'watch');
    if (mode === 'p2p') await f.turn();
    if (mode === 'sfu') {
      const consumed = f.rpc.find(value => value.method === shared.MessageType.SFU_CONSUME);
      assert.deepEqual(consumed.payload.rtpCapabilities.codecs.map(codec => codec.mimeType), ['video/AV1']);
      assert.equal(consumed.payload.rtpCapabilities.codecs[0].parameters['max-recv-level'], undefined);
    }
  });
  test(`${mode}: H264-only receiver explicitly rejects AV1 before media allocation`, async t => {
    const f = fixture(t, { mode, sourceCodec: 'av1' });
    await assert.rejects(f.sub.start(), /AV1.*Select H.264/);
    assert.deepEqual(f.states, ['unsupported']);
    assert.equal(f.sent.length + f.peers.length + f.transports.length + f.probes.length, 0);
  });
  test(`${mode}: a browser advertising AV1 level 3.1 receives 1080p120 once its decoder probe admits it`, async t => {
    // Chromium advertises libwebrtc's default AV1 level (3.1) whatever dav1d decodes; the probe decides.
    const f = fixture(t, { mode, sourceCodec: 'av1', negotiatedAv1Level: 5,
      availableCodecs: [{ mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'level-idx=5;profile=0;tier=0' }] });
    if (mode === 'sfu') f.producer('video');
    if (mode === 'sfu') await assert.rejects(f.open(), /consumer level is insufficient/);
    else await f.open();
    assert.equal(f.probes[0].video.contentType, 'video/AV1;profile=0;level-idx=12;tier=0');
    assert.equal(f.sent[0].action, 'watch');
    if (mode === 'p2p') {
      await f.turn();
      const answer = f.sent.find(message => message.action === 'control' && message.control.type === 'answer');
      assert.match(answer.control.sdp, /a=fmtp:\d+ profile=0;level-idx=12;tier=0/, 'the answer advertises the level the screen needs');
      assert.deepEqual(f.states, []);
    } else {
      const consumed = f.rpc.find(value => value.method === shared.MessageType.SFU_CONSUME);
      assert.equal(consumed.payload.rtpCapabilities.codecs[0].parameters['level-idx'], 12);
      // The modeled producer still declares level 3.1: a stream that cannot carry the profile stays refused.
      assert.ok(f.states.includes('unsupported'));
    }
  });
  test(`${mode}: AV1 at a level the decoder probe refuses is rejected before media allocation`, async t => {
    const f = fixture(t, { mode, sourceCodec: 'av1', supported: false,
      availableCodecs: [{ mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0;level-idx=5;tier=0' }] });
    await assert.rejects(f.sub.start(), /AV1.*Select H.264/);
    assert.deepEqual(f.states, ['unsupported']);
    assert.equal(f.probes.length, 1);
    assert.equal(f.sent.length + f.peers.length + f.transports.length, 0);
  });
  test(`${mode}: an AV1 receiver of another profile is not raised into one the probe never checked`, async t => {
    const f = fixture(t, { mode, sourceCodec: 'av1',
      availableCodecs: [{ mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=1;level-idx=5;tier=0' }] });
    await assert.rejects(f.sub.start(), /AV1.*Select H.264/);
    assert.equal(f.sent.length + f.peers.length + f.transports.length + f.probes.length, 0);
  });
  test(`${mode}: explicitly sufficient AV1 API and negotiated levels admit the requested high rendition`, async t => {
    const f = fixture(t, { mode, sourceCodec: 'av1', negotiatedAv1Level: 23,
      availableCodecs: [{ mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0;level-idx=23;tier=0' }] });
    if (mode === 'sfu') f.producer('video');
    await f.open();
    if (mode === 'p2p') await f.turn();
    assert.equal(f.probes[0].video.contentType, 'video/AV1;profile=0;level-idx=12;tier=0');
    assert.deepEqual(f.states, []);
  });
}

test('P2P screen answers cannot silently negotiate a different codec than the source descriptor', t => {
  const f = fixture(t);
  const { assertBrowserScreenCodec } = f.load('./browserScreenCodecs');
  assert.doesNotThrow(() => assertBrowserScreenCodec(answer, 'h264'));
  assert.throws(() => assertBrowserScreenCodec(answer, 'av1'), /does not match/);
  const av1 = answer.replace('H264/90000', 'AV1/90000');
  assert.doesNotThrow(() => assertBrowserScreenCodec(av1, 'av1'));
  assert.throws(() => assertBrowserScreenCodec(av1, 'h264'), /does not match/);
  assert.throws(() => assertBrowserScreenCodec(av1, 'av1', video), /level is insufficient/);
  assert.doesNotThrow(() => assertBrowserScreenCodec(av1, 'av1',
    { width: 852, height: 480, fps: 30, maxBitrateKbps: 1500 }));
  const { supportsBrowserAv1Level } = f.load('./browserScreenCodecs');
  assert.equal(supportsBrowserAv1Level(video, { 'level-idx': 23 }), true);
  for (const level of [5, '5', -1, 24, 31, 'invalid', null])
    assert.equal(supportsBrowserAv1Level(video, { 'level-idx': level }), false);
  for (const profile of [-1, 3, 'invalid', null])
    assert.equal(supportsBrowserAv1Level(video, { profile, 'level-idx': 23 }), false);
  for (const tier of [-1, 2, 'invalid', null])
    assert.equal(supportsBrowserAv1Level(video, { tier, 'level-idx': 23 }), false);
});

test('P2P answers and SFU capabilities extend H.264 Main only below the screen level (R-VOICE-11)', t => {
  const { h264MaxReceiveLevel, av1ReceiveLevel, withBrowserScreenReceiveParameters } = fixture(t).load('./browserScreenCodecs');
  const screen = shared.getScreenShareProfile({ width: 3840, height: 2160, fps: 30, maxBitrateKbps: 80000 }, 'source');
  const fullHd = { width: 1920, height: 1080, fps: 60, maxBitrateKbps: 12000 };
  assert.equal(av1ReceiveLevel({ profile: 0, 'level-idx': 5, tier: 0 }, fullHd), 9, 'Chromium\'s default AV1 3.1 is raised to 4.1, what 1080p60 needs');
  assert.equal(av1ReceiveLevel({}, fullHd), 9, 'an absent level means the RTP default, 3.1');
  assert.equal(av1ReceiveLevel({ 'level-idx': '9' }, fullHd), null, 'the level the screen needs is already offered');
  assert.equal(av1ReceiveLevel({ 'level-idx': 12 }, fullHd), null, 'a higher level is never lowered');
  for (const invalid of [{ 'level-idx': 'x' }, { profile: 3 }, { tier: 2 }])
    assert.equal(av1ReceiveLevel(invalid, fullHd), null);
  const av1Answer = answer.replace('H264/90000', 'AV1/90000')
    .replace('level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f', 'level-idx=5;profile=0;tier=0');
  assert.match(withBrowserScreenReceiveParameters(av1Answer, false, fullHd, 'av1'), /a=fmtp:\d+ level-idx=9;profile=0;tier=0\r\n/);
  assert.equal(withBrowserScreenReceiveParameters(av1Answer, false, fullHd, 'h264'), av1Answer, 'only an AV1 screen raises AV1');
  assert.equal(h264MaxReceiveLevel('4d001f', screen), '0033', 'a lower default level is extended to the screen');
  assert.equal(h264MaxReceiveLevel('4D001F', screen), '0033', 'SDP hex is case-insensitive');
  assert.equal(h264MaxReceiveLevel('4d0033', screen), null, 'the level the screen needs is already offered');
  assert.equal(h264MaxReceiveLevel('4d0034', screen), null, 'a higher level is never lowered');
  for (const other of ['42e01f', '640033', '4d01', undefined, 0x4d001f])
    assert.equal(h264MaxReceiveLevel(other, screen), null, `${String(other)} is not an H.264 Main profile-level-id`);
});

/** What Firefox's WebRTC receives: H.264 only as Constrained Baseline. */
const FIREFOX_CODECS = [{ mimeType: 'video/H264', clockRate: 90000,
  sdpFmtpLine: 'profile-level-id=42e01f;level-asymmetry-allowed=1;packetization-mode=1' }];

test('Firefox watches an H.264 screen, probing the Constrained Baseline it decodes at the level the screen needs (#858)', async t => {
  const f = fixture(t, { availableCodecs: FIREFOX_CODECS });
  await f.open();
  assert.match(f.probes[0].video.contentType, /profile-level-id=42e033;packetization-mode=1/);
  assert.deepEqual(f.states, []);
  assert.equal(f.peers.length, 1);
});

test('an H.264 Main screen Firefox answers without video is refused as its codec, not the network (#858)', async t => {
  const f = fixture(t, { availableCodecs: FIREFOX_CODECS, answerSdp: answer.replace('m=video 9 ', 'm=video 0 ') });
  await f.open();
  await f.turn().catch(() => {});
  for (let i = 0; i < 5 && !f.states.length; i++) await tick();
  assert.deepEqual(f.states, ['unsupported']);
});

test('an SFU screen Firefox cannot consume is refused as its codec, while a Chromium failure stays a failure (#858)', async t => {
  const refusal = 'Cannot consume producer video-x with provided capabilities';
  const firefox = fixture(t, { mode: 'sfu', availableCodecs: FIREFOX_CODECS, consumeError: refusal });
  firefox.producer('video');
  await firefox.open().catch(() => {});
  for (let i = 0; i < 5 && !firefox.states.length; i++) await tick();
  assert.deepEqual(firefox.states, ['unsupported']);
  const chromium = fixture(t, { mode: 'sfu', consumeError: refusal });
  chromium.producer('video');
  await chromium.open().catch(() => {});
  for (let i = 0; i < 5 && !chromium.states.length; i++) await tick();
  assert.deepEqual(chromium.states, ['connection-failed']);
});

/** What Safari receives, on the iPhone and iPad too: H.264 as Constrained High and Constrained Baseline, never Main. */
const SAFARI_CODECS = [
  { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f' },
  { mimeType: 'video/rtx', clockRate: 90000, sdpFmtpLine: 'apt=96' },
  { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' },
  { mimeType: 'video/H265', clockRate: 90000 },
  { mimeType: 'video/VP8', clockRate: 90000 },
];

test('p2p: Safari answers an H.264 Main screen through its Constrained High receiver, telling the publisher Main', async t => {
  const f = fixture(t, { availableCodecs: SAFARI_CODECS, answerSdp: answer.replace('profile-level-id=4d001f', 'profile-level-id=640c1f') });
  await f.open();
  assert.match(f.probes[0].video.contentType, /profile-level-id=640c33;packetization-mode=1/, 'probed as what it negotiates');
  const offer = ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 98 99 100', 'a=rtpmap:98 H264/90000',
    'a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d0033', 'a=rtpmap:99 rtx/90000', 'a=fmtp:99 apt=98',
    'a=rtpmap:100 H264/90000', 'a=fmtp:100 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e033',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', ''].join('\r\n');
  await f.turn(1, offer);
  const peer = f.peers[0];
  assert.match(peer.remoteDescription.sdp, /a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c33\r\n/);
  assert.match(peer.remoteDescription.sdp, /a=fmtp:100 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e033\r\n/);
  assert.match(peer.localDescription.sdp, /a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f\r\n/,
    'Safari keeps its own description');
  const sentAnswer = f.sent.find(signal => signal.action === 'control' && signal.control.type === 'answer');
  assert.ok(sentAnswer);
  assert.match(sentAnswer.control.sdp,
    /a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f;max-recv-level=0033\r\n/,
    'the publisher reads Main, extended to the level the screen needs');
  assert.deepEqual(f.states, []);
  assert.deepEqual(f.errors, []);
});

test('sfu: Safari consumes an H.264 Main screen through its Constrained High receiver', async t => {
  const h264 = (preferredPayloadType, profileLevelId) => ({ mimeType: 'video/H264', kind: 'video', clockRate: 90000,
    preferredPayloadType, parameters: { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': profileLevelId } });
  const routerCodecs = [h264(102, '42e01f'), h264(103, '4d003c')];
  const f = fixture(t, { mode: 'sfu', availableCodecs: SAFARI_CODECS, routerCodecs,
    // mediasoup-client matched the aliased router codec with Safari's Constrained High and its level.
    deviceCodecs: [h264(102, '42e01f'), h264(103, '640c1f')],
    consumedVideoCodec: { mimeType: 'video/H264', payloadType: 103, clockRate: 90000,
      parameters: { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': '4d003c' } } });
  f.producer('video');
  await f.open();
  assert.deepEqual(f.loads[0].codecs.map(codec => codec.parameters['profile-level-id']), ['42e01f', '640c3c']);
  assert.equal(routerCodecs[1].parameters['profile-level-id'], '4d003c', 'the server\'s reply is left untouched');
  const consume = f.rpc.find(call => call.method === shared.MessageType.SFU_CONSUME);
  assert.deepEqual(JSON.parse(JSON.stringify(consume.payload.rtpCapabilities.codecs.map(codec => codec.parameters))),
    [{ 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': '42e01f' },
      { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': '4d001f', 'max-recv-level': '0033' }],
    'the server consumes Main for this browser, at the level the screen needs');
  assert.equal(f.transports[0].consumers[0].rtpParameters.codecs[0].parameters['profile-level-id'], '640c3c');
  assert.deepEqual(f.states, []);
  assert.deepEqual(f.errors, []);
});

/**
 * What the phone's WebRTC (react-native-webrtc) receives on every Android phone whose H.264 decoder is not named
 * `OMX.qcom.`/`OMX.Exynos.`: H.264 only as Constrained Baseline 3.1, beside VP8, VP9 and AV1.
 */
const PHONE_CODECS = [
  { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' },
  { mimeType: 'video/rtx', clockRate: 90000, sdpFmtpLine: 'apt=96' },
  { mimeType: 'video/VP8', clockRate: 90000 },
  { mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0' },
];

test('p2p: the phone answers an H.264 Main screen through its Constrained Baseline receiver, telling the publisher Main', async t => {
  const f = fixture(t, { availableCodecs: PHONE_CODECS, mainUnderBaseline: true,
    answerSdp: answer.replace('profile-level-id=4d001f', 'profile-level-id=42e01f') });
  await f.open();
  assert.match(f.probes[0].video.contentType, /profile-level-id=42e033;packetization-mode=1/, 'probed as what it negotiates');
  const offer = ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 98', 'a=rtpmap:98 H264/90000',
    'a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d0033',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', ''].join('\r\n');
  await f.turn(1, offer);
  assert.match(f.peers[0].remoteDescription.sdp, /a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e033\r\n/);
  const sentAnswer = f.sent.find(signal => signal.action === 'control' && signal.control.type === 'answer');
  assert.ok(sentAnswer);
  assert.match(sentAnswer.control.sdp,
    /a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d001f;max-recv-level=0033\r\n/,
    'the publisher reads Main, extended to the level the screen needs');
  assert.deepEqual(f.states, []);
  assert.deepEqual(f.errors, []);
});

test('sfu: the phone consumes an H.264 Main screen through its Constrained Baseline receiver', async t => {
  const h264 = (preferredPayloadType, profileLevelId) => ({ mimeType: 'video/H264', kind: 'video', clockRate: 90000,
    preferredPayloadType, parameters: { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': profileLevelId } });
  const f = fixture(t, { mode: 'sfu', availableCodecs: PHONE_CODECS, mainUnderBaseline: true,
    routerCodecs: [h264(102, '42e01f'), h264(103, '4d003c')],
    // Matched in the router's order, the one H.264 receiver took both router codecs, at its own level (mediasoup-client).
    deviceCodecs: [h264(102, '42e01f'), h264(103, '42e01f')],
    consumedVideoCodec: { mimeType: 'video/H264', payloadType: 103, clockRate: 90000,
      parameters: { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': '4d003c' } } });
  f.producer('video');
  await f.open();
  assert.deepEqual(f.loads[0].codecs.map(codec => codec.parameters['profile-level-id']), ['42e01f', '42e03c']);
  assert.deepEqual(f.loadOrders, [false], 'One local codec cannot take two router codecs in the device\'s order.');
  const consume = f.rpc.find(call => call.method === shared.MessageType.SFU_CONSUME);
  assert.deepEqual(JSON.parse(JSON.stringify(consume.payload.rtpCapabilities.codecs.map(codec => codec.parameters))),
    [{ 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': '42e01f' },
      { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': '4d001f', 'max-recv-level': '0033' }],
    'the server consumes Main for this phone, at the level the screen needs');
  assert.equal(f.transports[0].consumers[0].rtpParameters.codecs[0].parameters['profile-level-id'], '42e03c');
  assert.deepEqual(f.states, []);
  assert.deepEqual(f.errors, []);
});

test('without its platform saying so, a Constrained Baseline receiver is not given Main (Firefox)', async t => {
  const h264 = (preferredPayloadType, profileLevelId) => ({ mimeType: 'video/H264', kind: 'video', clockRate: 90000,
    preferredPayloadType, parameters: { 'level-asymmetry-allowed': 1, 'packetization-mode': 1, 'profile-level-id': profileLevelId } });
  const f = fixture(t, { mode: 'sfu', availableCodecs: PHONE_CODECS, routerCodecs: [h264(102, '42e01f'), h264(103, '4d003c')] });
  f.producer('video');
  await f.open();
  assert.deepEqual(f.loads[0].codecs.map(codec => codec.parameters['profile-level-id']), ['42e01f', '4d003c']);
  assert.deepEqual(f.loadOrders, [true]);
});

for (const [label, receive, reason] of [
  ['Firefox, which lists no H.264 Main, keeps none of an AV1 screen', [...FIREFOX_CODECS, { mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0' }], 'unsupported'],
  ['Chromium keeps none of an AV1 screen', [...codecs, { mimeType: 'video/AV1', clockRate: 90000, sdpFmtpLine: 'profile=0' }], 'connection-failed'],
]) {
  test(`sfu: ${label} over a working connection: ${reason} (#858)`, async t => {
    // The desktop's AV1 reached Firefox's connection and never became video: that is its decoder, not the network.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t, { mode: 'sfu', sourceCodec: 'av1', availableCodecs: receive, negotiatedAv1Level: 23 });
    f.producer('video');
    await f.open();
    f.transports[0].consumers[0].getStats = () => Promise.resolve(new Map([
      ['pair', { type: 'candidate-pair', state: 'succeeded', bytesReceived: 52000 }],
    ]));
    t.mock.timers.tick(30000);
    for (let i = 0; i < 8 && !f.states.length; i++) await tick();
    assert.deepEqual(f.states, [reason]);
  });
}
