'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const {
  getScreenShareProfile, getScreenH264ProfileLevelId, messageReferenceSchema, nativeScreenSourceSchema, nativeScreenP2pControlSchema,
  nativeScreenRenditionSchema, nativeScreenEndpointDiagnosticsSchema, screenShareProfileKey,
} = require('@monky/shared');
const { createCaptureBridge, cloneCaptureTarget: cloneSource, captureEncoderProfile } = require('./captureBackend.cjs');
const { GPU_PRIORITIES } = require('./captureDiagnostics.cjs');
const { isEncoderRegistrationFailure } = require('./captureFailureEvidence.cjs');
const { LiveSenderFlow } = require('./encodedSender.cjs');
const { NativeRtcCommands, assertNativeRtcEngineClosed } = require('./nativeRtcCommands.cjs');
const { NativeP2pBroker } = require('./nativeP2pBroker.cjs');
const { NativeP2pTransport } = require('./nativeP2pTransport.cjs');
const { NativeSignalOutbox } = require('./nativeSignalOutbox.cjs');
const { NativeSfuBroker } = require('./nativeSfuBroker.cjs');
const { NativeSfuTransport } = require('./nativeSfuTransport.cjs');
const { NativeScreenRoutes } = require('./nativeScreenRoutes.cjs');
const { NativePresentationBridge } = require('./nativePresentationBridge.cjs');
const { NativePcmCaptureBridge } = require('./nativePcmCaptureBridge.cjs');
const { createNativeAudioOutput } = require('./nativeAudioOutput.cjs');
const { NativeAudioReceiveAdapter } = require('./nativeAudioReceiveAdapter.cjs');
const { assertNativeAudioOutputStopped } = require('./nativeAudioOutputOwner.cjs');
const { within, notifyObserver } = require('./asyncTools.cjs');
const { rtpReports, decoderObservations, decoderFailureObservations } = require('./nativeVideoDiagnostics.cjs');

const cancelled = () => new DOMException('The native screen endpoint was retired.', 'AbortError');
const endpointOwners = new WeakMap();
const gameStartupFailures = new Set([
  'ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE', 'ERR_SCREEN_CAPTURE_SOURCE', 'ERR_SCREEN_CAPTURE_SOURCE_INITIALIZATION',
]);
// The browser receivers' policy: a transport that does not reconnect within this time has failed.
const TRANSPORT_DISCONNECT_GRACE_MS = 10000;

class NativeScreenEndpoint {
  constructor(options) {
    const { runtime, textures, role, mode, sessionId, publisherSessionId, channelId, pipelineId,
      target, captureDirectory, destination, send, rpc, onError, onState, onDiagnostic } = options;
    assert.ok(['publish', 'receive'].includes(role) && ['p2p', 'sfu'].includes(mode));
    for (const value of [sessionId, publisherSessionId, channelId]) {
      messageReferenceSchema.parse(value);
      assert.ok(!value.includes('\0') && Buffer.byteLength(value) <= 128);
    }
    const source = nativeScreenSourceSchema.parse(options.source);
    const profile = getScreenShareProfile(source.video, options.quality, source.codec);
    const rendition = nativeScreenRenditionSchema.parse({ sourceInstanceId: source.instanceId, pipelineId, video: profile });
    assert.equal(role === 'publish', sessionId === publisherSessionId);
    const audio = options.audio ?? null;
    assert.equal(source.audio, audio !== null, 'Native A/V requires explicit capture and output configuration.');
    if (audio) {
      assert.ok(typeof audio.sinkId === 'string' && audio.sinkId.length <= 512 && !audio.sinkId.includes('\0'));
      assert.equal(typeof audio.muted, 'boolean');
      assert.ok(Number.isFinite(audio.volume) && audio.volume >= 0 && audio.volume <= 2);
      assert.equal(typeof audio.output?.createMessageChannel, 'function');
      if (role === 'publish') {
        assert.equal(typeof audio.captureModule?.createPacketCapture, 'function');
        assert.ok(Number.isSafeInteger(audio.maxBitrateBps) && audio.maxBitrateBps >= 6000 && audio.maxBitrateBps <= 510000);
      }
    }
    assert.equal(typeof runtime?.rtc?.createEngine, 'function');
    for (const method of ['importSharedTexture', 'sendSharedTexture']) assert.equal(typeof textures?.[method], 'function');
    for (const observer of [onError, onState, onDiagnostic]) assert.equal(typeof observer, 'function');
    const timers = options.timers ?? { setTimeout, clearTimeout };
    for (const method of ['setTimeout', 'clearTimeout']) assert.equal(typeof timers[method], 'function');
    if (mode === 'p2p') assert.equal(typeof send, 'function');
    else assert.equal(typeof rpc, 'function');
    if (role === 'publish') {
      cloneSource(target);
      assert.equal(captureEncoderProfile(options.captureEncoder ?? 'auto', target).codec, source.codec ?? 'h264',
        'The selected capture encoder must match the announced screen codec.');
      if (options.preserveAspectRatio !== undefined) assert.equal(typeof options.preserveAspectRatio, 'boolean');
      if (options.h264Profile !== undefined) {
        assert.ok(['main', 'constrained-baseline'].includes(options.h264Profile), 'Unknown H.264 screen profile.');
        assert.notEqual(source.codec, 'av1', 'An AV1 screen has no H.264 profile.');
      }
      assert.ok(path.isAbsolute(captureDirectory));
    } else assert.ok(destination && typeof destination.frame?.isDestroyed === 'function');
    Object.assign(this, { runtime, role, mode, sessionId, publisherSessionId, channelId, pipelineId, source, profile,
      rendition, captureDirectory, destination, send, rpc, onError, onState, onDiagnostic, timers });
    this.audio = audio;
    this.audioMuted = audio?.muted ?? true;
    this.audioVolume = audio?.volume ?? 1;
    // Whether the receiver holds audioMuted/audioVolume. Until it connects, connecting applies them.
    this.audioApplied = true;
    this.target = target ? cloneSource(target) : null;
    this.captureEncoder = options.captureEncoder ?? 'auto';
    this.encoderRetried = false;
    this.gpuPriority = options.gpuPriority ?? 'default';
    assert.ok(GPU_PRIORITIES.includes(this.gpuPriority), 'Unknown capture GPU priority.');
    // The compatible format's Constrained Baseline (#858): its encoder and its engine negotiate only that profile.
    this.h264Profile = options.h264Profile ?? 'main';
    this.preserveAspectRatio = options.preserveAspectRatio ?? true;
    this.isSourcePaused = options.isSourcePaused ?? (() => false);
    this.assertSourceCurrent = options.assertSourceCurrent ?? (() => {});
    this.onPreview = options.onPreview ?? null;
    this.pending = new Set();
    this.demandWork = new Set();
    this.sourceEnabled = false;
    this.sourceAttached = false;
    this.sourceGateWork = null;
    this.connections = new Map();
    this.peerReadiness = new Map();
    this.pendingControlBytes = 0;
    this.pendingControlCount = 0;
    this.sfuStates = new Map();
    this.transportGrace = null;
    this.transportFailed = false;
    this.errors = [];
    this.reported = new WeakSet();
    this.early = [];
    this.demand = 0;
    this.previewDemand = false;
    this.closing = false;
    this.stopRequested = false;
    this.nativeClosed = false;
    this.closed = false;
    this.abort = new AbortController();
    this.captureState = 'waiting';
    this.captureMode = null;
    this.engine = runtime.rtc.createEngine({
      maxResources: 64, maxDecodedFrames: 16,
      maximumH264Level: role === 'publish' ? Number.parseInt(getScreenH264ProfileLevelId(profile).slice(-2), 16) : 60,
      requireAudio: source.audio,
      videoInput: role !== 'publish' ? 'nv12' : source.codec === 'av1' ? 'encoded-av1'
        : options.h264Profile === 'constrained-baseline' ? 'encoded-h264-cb' : 'encoded-h264',
    }, event => {
      if (!this.transport) { this.early.push(event); return; }
      this.track(this.dispatch(event));
    });
    this.commands = new NativeRtcCommands(this.engine);
    endpointOwners.set(this, { engine: this.engine, commands: this.commands, locallyRetired: false, fullyRetired: false });
    this.track(this.engine.ready);
    try {
      this.routes = new NativeScreenRoutes({ maximumPeers: 64, maximumReceivers: 64 });
      this.presentation = new NativePresentationBridge(this.engine, textures, error => this.report(error), { drainTimeoutMs: 12000 });
      if (audio) {
        this.audioOutput = createNativeAudioOutput({
          ...audio.output, engine: this.engine, commands: this.commands, sessionId: pipelineId,
          protocol: require('@monky/shared'), onError: error => this.report(error),
        });
        this.audioAdapter = new NativeAudioReceiveAdapter({
          engine: this.engine, output: this.audioOutput.owner, callId: source.instanceId, channelId,
          isCurrent: () => !this.closing,
        });
      }
      if (mode === 'p2p') {
        this.outbox = new NativeSignalOutbox({
          carrier: send, timers, onFailure: (error, scope) => this.report(error, scope),
          isCurrent: (remote, control) => {
            const peer = this.broker.getPeer(remote);
            return !this.closing && peer !== null && ['opening', 'open'].includes(peer.status)
              && peer.connectionId === control.connectionId && peer.generation === control.generation;
          },
        });
        this.broker = new NativeP2pBroker({
          engine: this.engine, commands: this.commands, routes: this.routes, localSessionId: sessionId,
          callId: source.instanceId, channelId, syncGroup: source.instanceId, maximumPeers: 64,
          controlVersion: source.audio ? 2 : 1, audio: this.audioAdapter ?? null,
          isCurrent: () => !this.closing, onError: (error, context) => this.report(error, context),
          send: (remote, value) => this.outbox.send(remote, nativeScreenP2pControlSchema.parse(value)),
          onPeerState: state => { this.refreshCapture(); this.observe({ type: 'peer', state }); },
          onPublicationState: () => this.refreshCapture(),
        });
        this.transport = new NativeP2pTransport(this.broker, error => this.report(error), {
          audioPublication: source.audio,
          preparePeer: async (peerId, remoteSessionId, attempt) => {
            if (this.role === 'publish') await this.commands.request('peer.configureBitrate', peerId, {
              startBitrateBps: Math.min(5000000, this.profile.maxBitrateKbps * 1000),
              maxBitrateBps: this.profile.maxBitrateKbps * 1000,
            });
            else await this.commands.request('peer.configureVideoPlayout', peerId, { minimumDelayMs: 0 });
            this.abort.signal.throwIfAborted();
            // A closed attempt must not mark a later connection of the same remote as prepared.
            if (this.connections.get(remoteSessionId) !== attempt) throw cancelled();
            this.peerReady(remoteSessionId).resolve();
          },
        });
      } else {
        this.broker = new NativeSfuBroker({
          engine: this.engine, commands: this.commands, routes: this.routes, rpc, channelId,
          publisherSessionId: sessionId, screenSessionId: pipelineId,
          isCurrent: () => !this.closing,
          isWatchCurrent: (publisher, share, version) => !this.closing && role === 'receive'
            && publisher === publisherSessionId && share === source.shareId && version === this.watchVersion,
          ...(audio ? {
            audio: this.audioAdapter, callId: source.instanceId, connectionId: pipelineId, generation: 1,
            nativeCapabilities: runtime.rtc.capabilities(),
            isAudioWatchCurrent: (publisher, share, version) => !this.closing && role === 'receive'
              && publisher === publisherSessionId && share === source.shareId && version === this.watchVersion,
            isAudioPublicationCurrent: context => !this.closing && this.demand > 0 && role === 'publish'
              && context.sourceId === this.pcm?.sourceId && context.shareId === source.shareId
              && context.syncGroup === source.instanceId,
          } : {}),
          onError: error => this.report(error),
        });
        this.transport = new NativeSfuTransport(this.broker, error => this.report(error), { audioPublication: source.audio });
      }
      for (const event of this.early.splice(0)) this.track(this.dispatch(event));
      this.ready = this.initialize();
    } catch (error) {
      // Once an engine exists, return its owner even if composition fails.
      // The caller observes ready's rejection and still has a real close path.
      this.ready = Promise.reject(error);
    }
    this.track(this.ready);
  }

  report(value, context) {
    const error = value instanceof Error ? value : new Error(String(value));
    if ((this.closing || this.stopRequested) && error.name === 'AbortError') return;
    if (this.reported.has(error)) return;
    this.reported.add(error);
    if (this.errors.length < 32) this.errors.push(error);
    notifyObserver('Native screen error observer', this.onError, error, context);
  }

  observe(state) {
    try { this.onState(state); }
    catch (error) { this.report(error); }
  }

  track(work) {
    this.pending.add(work);
    void work.then(() => this.pending.delete(work), error => { this.pending.delete(work); this.report(error); });
    return work;
  }

  async initialize() {
    await this.engine.ready;
    this.abort.signal.throwIfAborted();
    if (this.role === 'receive' && this.audio) {
      await this.audioOutput.owner.start(this.audio.sinkId, this.abort.signal);
      this.abort.signal.throwIfAborted();
    }
    if (this.mode === 'p2p') {
      await this.broker.setRoster(this.publisherSessionId, [this.source.shareId]);
      if (this.role === 'receive') await this.broker.setRoster(this.sessionId, []);
    } else {
      this.routes.setRoster(this.publisherSessionId, [this.source.shareId]);
      if (this.role === 'receive')
        this.watchVersion = this.routes.setWatching(this.publisherSessionId, this.source.shareId, this.destination);
    }
    if (this.role === 'publish') {
      const { width, height, fps, maxBitrateKbps } = this.profile;
      const created = await this.commands.request('source.createEncodedVideo', 0,
        { width, height, fps, syncGroup: this.source.instanceId, enabled: false });
      this.sourceId = created.sourceId;
      this.flow = new LiveSenderFlow({
        engine: this.engine, sourceId: this.sourceId, initialBitrateKbps: Math.min(5000, maxBitrateKbps), fps,
        onError: error => this.report(error), onWritable: () => this.host?.resumePackets(),
      });
      this.abort.signal.throwIfAborted();
      this.sourceDescription = {
        sourceId: this.sourceId, shareId: this.source.shareId, syncGroup: this.source.instanceId,
        maxFramerate: fps, maxBitrateBps: maxBitrateKbps * 1000,
        ...(this.mode === 'sfu' ? { nativeScreen: this.rendition } : {}),
      };
    }
    this.refreshCapture();
  }

  async startAudioSource() {
    this.assertDemandCurrent();
    this.pcm = new NativePcmCaptureBridge(this.engine, this.commands, this.audio.captureModule,
      error => this.report(error), { captureHub: this.audio.captureHub ?? null });
    const selection = this.target.kind === 'monitor' ? { excludePid: process.pid }
      : { includeWindowId: this.target.platform === 'darwin' ? this.target.windowId : this.target.hwnd,
        expectedProcessId: this.target.expectedProcessId,
        ...(this.target.expectedProcessStartTimeUs === undefined ? {}
          : { expectedProcessStartTimeUs: this.target.expectedProcessStartTimeUs }) };
    const captured = await this.pcm.start(selection, this.source.instanceId, this.abort.signal);
    this.assertDemandCurrent();
    // A quiet application can legitimately have no packet yet. Publish its
    // disabled source and let the first real capture packet establish its epoch.
    this.pcm.arm();
    this.audioPublication = await this.transport.addAudioSource({
      sourceId: captured.sourceId, screenAudioShareId: this.source.shareId,
      syncGroup: this.source.instanceId, maxBitrateBps: this.audio.maxBitrateBps,
    }, this.abort.signal);
  }

  async dispatch(event) {
    if (this.audioOutput?.owner.handleNativeEvent(event)) return;
    if (event.type === 'frame') {
      const delivered = await this.presentation.publish(event, this.closing ? null : this.routes.resolveFrame(event));
      if (delivered.imported && !this.firstFrame) {
        this.firstFrame = true;
        this.observe({ type: 'frame' });
      }
    } else if (event.type === 'source.encodedFeedback') this.flow?.feedback(event);
    else if (event.type === 'source.encodedFrameReleased') {
      assert.ok(this.flow, 'Encoded retirement has no source owner.');
      this.flow.released(event);
      this.host?.resumePackets();
    } else if (event.type === 'error') {
      const error = Object.assign(new Error(event.data.message), event.data);
      if (event.data.terminal === false) this.onDiagnostic(error);
      // A failed resource of one peer retires that peer alone: its broker reports it with the
      // viewer's scope. Engine-wide and unowned failures still belong to the whole pipeline.
      else if (event.target === 0 || await this.transport.handleEvent(event) !== true) throw error;
    } else if (event.type === 'sfu.state') {
      this.sfuStates.set(event.target, event.data.state);
      this.refreshCapture();
      this.observe({ type: 'transport', state: event.data.state });
      this.superviseTransport(event.target, event.data.state);
    } else await this.transport.handleEvent(event);
  }

  /**
   * A screen transport that fails, closes or stays disconnected never recovers by itself (there is no
   * ICE restart). Fail like the browser receivers do: a publisher retires the pipeline and its viewers
   * reconnect through a new one, and a viewer's own failure makes it reconnect automatically.
   */
  superviseTransport(target, state) {
    if (this.mode !== 'sfu') return;
    const own = this.broker.transports.get(this.role === 'publish' ? 'send' : 'recv');
    if (own?.nativeId !== target || this.transportFailed || this.stopRequested || this.closing) return;
    if (state === 'failed' || state === 'closed') { this.failTransport(state); return; }
    if (state === 'connected' || state === 'completed') {
      this.timers.clearTimeout(this.transportGrace);
      this.transportGrace = null;
    } else if (state === 'disconnected' && this.transportGrace === null) {
      this.transportGrace = this.timers.setTimeout(() => {
        this.transportGrace = null;
        const current = this.broker.transports.get(this.role === 'publish' ? 'send' : 'recv');
        const latest = this.sfuStates.get(target);
        if (current?.nativeId === target && latest !== 'connected' && latest !== 'completed') this.failTransport(state);
      }, TRANSPORT_DISCONNECT_GRACE_MS);
      this.transportGrace?.unref?.();
    }
  }

  failTransport(state) {
    this.timers.clearTimeout(this.transportGrace);
    this.transportGrace = null;
    if (this.transportFailed || this.stopRequested || this.closing) return;
    this.transportFailed = true;
    this.report(Object.assign(new Error(`The native screen SFU transport is ${state}.`),
      { code: 'ERR_NATIVE_SFU_TRANSPORT_FAILED' }));
  }

  connected() {
    if (this.mode === 'sfu') {
      const transport = this.broker.transports.get('send');
      const state = this.sfuStates.get(transport?.nativeId);
      return state === 'connected' || state === 'completed';
    }
    return [...this.connections.keys()].some(id => this.broker.getPeer(id)?.nativeState.connectionState === 'connected');
  }

  refreshCapture() {
    if (!this.flow) return;
    const stopping = this.stopRequested || this.closing;
    this.flow.setDemand(!stopping && this.demand > 0
      && (this.mode === 'sfu' ? this.sfuPublicationRequested === true : this.broker.sourceDemand(this.sourceId) > 0));
    this.flow.setConnected(!stopping && this.connected());
    if (!stopping && (this.previewDemand || (this.flow.demand && this.flow.connected)) && !this.captureWork) {
      this.captureWork = this.startCapture();
      this.track(this.captureWork);
    }
  }

  refreshSourceState() {
    if (!this.flow || this.stopRequested || this.closing) return Promise.resolve();
    const paused = this.isSourcePaused();
    const enabled = this.sourceAttached && !paused;
    this.flow.setCapturePaused(paused || !!this.sourceGateWork || (enabled && !this.sourceEnabled));
    if (this.sourceGateWork) return this.sourceGateWork;
    if (enabled === this.sourceEnabled) return Promise.resolve();
    // A hidden source must pause the native recovery clock as well as JS admission,
    // including when exclusive fullscreen stops producing packets altogether.
    const work = (async () => {
      while (!this.stopRequested && !this.closing) {
        const enabled = this.sourceAttached && !this.isSourcePaused();
        if (enabled !== this.sourceEnabled) {
          const result = await this.commands.request('source.setEnabled', this.sourceId, { enabled });
          assert.equal(result.enabled, enabled);
          this.sourceEnabled = enabled;
          if (this.stopRequested || this.closing) return;
          if (enabled) await this.flow.requestIdr();
        }
        if (enabled !== (this.sourceAttached && !this.isSourcePaused())) continue;
        this.flow.setCapturePaused(this.isSourcePaused());
        return;
      }
    })();
    this.sourceGateWork = work;
    this.demandWork.add(work);
    const clear = () => {
      this.demandWork.delete(work);
      if (this.sourceGateWork === work) this.sourceGateWork = null;
    };
    void work.then(clear, clear);
    return this.track(work);
  }

  async setDemand(count, preview = this.previewDemand) {
    assert.equal(this.role, 'publish');
    assert.ok(Number.isSafeInteger(count) && count >= 0 && count <= 64);
    assert.equal(typeof preview, 'boolean');
    assert.ok(count > 0 || !preview || !this.publicationWork,
      'A network publication must retire before a local-only preview replaces it.');
    if (count === 0 && !preview) return this.close();
    this.assertDemandCurrent();
    const work = this.applyDemand(count, preview);
    this.demandWork.add(work);
    const remove = () => this.demandWork.delete(work);
    void work.then(remove, remove);
    return work;
  }

  assertDemandCurrent() {
    if (this.stopRequested || this.closing) throw cancelled();
    this.abort.signal.throwIfAborted();
  }

  async applyDemand(count, preview) {
    this.demand = count;
    this.previewDemand = preview;
    this.refreshCapture();
    await this.ready;
    this.assertDemandCurrent();
    if (count === 0) { this.refreshCapture(); return; }
    if (!this.publicationWork) {
      this.publicationWork = this.track((async () => {
        this.publication = await this.transport.addSource(this.sourceDescription, this.abort.signal);
        this.assertDemandCurrent();
        this.sourceAttached = true;
        await this.refreshSourceState();
      })());
    }
    await this.publicationWork;
    this.assertDemandCurrent();
    if (this.audio) {
      if (!this.audioStartWork) this.audioStartWork = this.track(this.startAudioSource());
      await this.audioStartWork;
      this.assertDemandCurrent();
    }
    if (this.mode === 'sfu') {
      await this.broker.setProducerEnabled(this.publication.producerId, count > 0);
      this.assertDemandCurrent();
      this.sfuPublicationRequested = true;
      if (this.audioPublication) await this.broker.syncAudioProducer(this.audioPublication.producerId);
    }
    this.refreshCapture();
  }

  async startCapture() {
    this.captureState = 'starting';
    this.observe({ type: 'capture', state: this.captureState });
    let target = this.target;
    for (;;) {
      try {
        await this.startCaptureAttempt(target);
        break;
      } catch (error) {
        const retryEncoder = this.canRetryEncoder(error);
        if (!retryEncoder && !this.canRetryGameCapture(error, target)) throw error;
        await this.retireFailedStartup(error);
        if (retryEncoder) this.encoderRetried = true;
        else {
          this.gameCaptureRetirement = this.host.snapshot();
          target = cloneSource({ ...this.target, kind: 'window' });
        }
        await this.removeOwnedDirectory();
        this.abort.signal.throwIfAborted();
        this.assertSourceCurrent();
        if (!retryEncoder) this.observe({ type: 'capture-fallback' });
      }
    }
    this.abort.signal.throwIfAborted();
    this.captureState = 'running';
    this.observe({ type: 'capture', state: this.captureState });
  }

  /** Retires a host that failed before its first frame, so another one can take its place. */
  async retireFailedStartup(error) {
    this.recoveringHost = this.host;
    // Logged once the host retired: its last OBS lines (why it failed) reach stderr after its error.
    try {
      this.assertSourceCurrent();
      await this.stopCaptureHost(this.host);
    } finally { this.onDiagnostic(error); }
    assert.equal(this.host.snapshot().nativeClosed, true, 'A failed capture host must retire before another one starts.');
    assert.equal(this.host.liveFrames.packets, 0, 'A running capture cannot restart its encoded timeline in place.');
    assert.equal(this.flow.inFlight.size, 0);
  }

  canRetryStartup() {
    return !this.abort.signal.aborted && this.captureMode === null && this.host?.liveFrames.packets === 0;
  }

  canRetryGameCapture(error, target) {
    return target.kind === 'game' && gameStartupFailures.has(error.code) && this.canRetryStartup();
  }

  /** A new host tests the GPU again. Once per share: a GPU that really lacks the encoder must fail visibly. */
  canRetryEncoder(error) {
    return !this.encoderRetried && isEncoderRegistrationFailure(error) && this.canRetryStartup();
  }

  /** The Windows host's GPU scheduling and periodic counters, with the sender's, for Main's log. */
  captureDiagnostic(diagnostic) {
    if (this.closing || this.stopRequested) return;
    if (diagnostic.kind === 'gpu-scheduling') {
      this.observe({ type: 'capture-gpu', gpu: diagnostic.value });
      return;
    }
    if (!this.flow) return;
    const flow = this.flow.snapshot();
    const allocation = flow.feedback?.bitrateBps;
    this.observe({ type: 'capture-health', health: diagnostic.value,
      video: { fps: this.profile.fps, maxBitrateKbps: this.profile.maxBitrateKbps },
      sender: {
        observed: flow.observed, admitted: flow.admitted, awaitingIdr: flow.awaitingIdr,
        inputBackpressure: flow.inputBackpressure, keyframeRequests: flow.keyframeRequests,
        nativeRecoveryRequests: flow.nativeRecoveryRequests, bitrateSettingsUpdates: flow.bitrateSettingsUpdates,
        sourcePausedPackets: flow.sourcePausedPackets, settingsKbps: flow.currentSettingsKbps,
        allocationKbps: Number.isInteger(allocation) ? Math.round(allocation / 1000) : null,
        capturePaused: flow.capturePaused, paused: flow.paused,
      } });
  }

  async stopCaptureHost(host) {
    try { await host?.stop(); }
    catch (error) {
      if (error.code === 'ERR_SCREEN_CAPTURE_SOURCE_LOST' && host.snapshot().nativeClosed) {
        // The source disappeared, but the bridge proved complete native retirement.
        this.report(error);
        return;
      }
      const expected = gameStartupFailures.has(error.code) || isEncoderRegistrationFailure(error);
      if (host !== this.recoveringHost || !expected || !host.snapshot().nativeClosed) throw error;
    }
  }

  async startCaptureAttempt(target) {
    this.abort.signal.throwIfAborted();
    this.assertSourceCurrent();
    const mode = target.kind === 'game' ? 'game' : 'normal';
    this.observe({ type: 'capture-mode', capture: { mode, ready: false } });
    const runId = randomBytes(16).toString('hex');
    this.runDirectory = path.join(this.captureDirectory, `monky-screen-capture-${runId}`);
    this.directoryCreated = false;
    this.directoryRemoved = false;
    await fs.mkdir(this.runDirectory);
    this.directoryCreated = true;
    this.runId = runId;
    this.abort.signal.throwIfAborted();
    while (this.isSourcePaused()) {
      await require('node:timers/promises').setTimeout(100, undefined, { signal: this.abort.signal });
      this.abort.signal.throwIfAborted();
    }
    const { width, height, fps, maxBitrateKbps } = this.profile;
    const windowsHost = this.runtime.host.kind === 'verified-native-screen-capture-host';
    this.host = createCaptureBridge({
      host: this.runtime.host, runtime: this.runtime.obs, runId, runDirectory: this.runDirectory,
      encoder: this.captureEncoder,
      ...(this.source.codec === 'av1' ? {} : { h264Profile: this.h264Profile }),
      ...(windowsHost ? { gpuPriority: this.gpuPriority, onCaptureDiagnostic: diagnostic => this.captureDiagnostic(diagnostic) } : {}),
      bitrateCeilingKbps: maxBitrateKbps,
      video: { width, height, fps, bitrateKbps: Math.min(5000, maxBitrateKbps),
        scaleMode: this.preserveAspectRatio ? 'fit' : 'stretch' },
      isSourcePaused: this.isSourcePaused,
      onError: error => {
        if (!this.canRetryEncoder(error) && !this.canRetryGameCapture(error, target)) this.report(error);
      }, onPacket: frame => {
        if (this.captureMode === null) {
          this.captureMode = mode;
          this.observe({ type: 'capture-mode', capture: { mode, ready: true } });
        }
        this.refreshSourceState();
        const result = this.flow.packet(frame);
        if (!this.stopRequested && this.previewDemand && result !== false && !this.isSourcePaused()) {
          try { this.onPreview?.(frame); }
          catch (error) { this.onDiagnostic(error); }
        }
        return result;
      }, onNotice() {},
    });
    await this.host.prepare(target, this.abort.signal);
    this.abort.signal.throwIfAborted();
    // Feedback can arrive before capture. Bind only the host that produced its
    // first AU, so a rejected Game Capture attempt owns no feedback or RTC copy.
    await this.host.start(target);
    this.abort.signal.throwIfAborted();
    this.flow.bind(this.host);
  }

  async connectPeer(remoteSessionId, configuration) {
    assert.equal(this.mode, 'p2p');
    messageReferenceSchema.parse(remoteSessionId);
    await this.ready;
    this.abort.signal.throwIfAborted();
    assert.ok(!this.connections.has(remoteSessionId));
    if (this.role === 'receive') assert.equal(remoteSessionId, this.publisherSessionId);
    await this.broker.setRoster(remoteSessionId, this.role === 'receive' ? [this.source.shareId] : []);
    // Each connection attempt is its own object, so late work of a closed attempt can recognize itself.
    const attempt = { ...configuration };
    this.connections.set(remoteSessionId, attempt);
    let peerId;
    try { peerId = await this.transport.connect(remoteSessionId, attempt); }
    catch (error) {
      // closePeer() already rejected and removed a closed attempt's readiness; recreating it here
      // would leave a stale entry that refuses (or prematurely admits) the next connection's CONTROL.
      if (this.connections.get(remoteSessionId) === attempt) {
        this.connections.delete(remoteSessionId);
        this.peerReadiness.get(remoteSessionId)?.reject(error);
        this.peerReadiness.delete(remoteSessionId);
        this.refreshCapture();
      }
      throw error;
    }
    if (this.role === 'receive') {
      if (this.audio) {
        await this.broker.setAudioMuted(remoteSessionId, this.source.shareId, this.audioMuted);
        await this.broker.setAudioVolume(remoteSessionId, this.source.shareId, this.audioVolume);
      }
      await this.broker.watch(remoteSessionId, this.source.shareId, this.destination);
    }
    this.refreshCapture();
    return peerId;
  }

  async receiveControl(remoteSessionId, value) {
    assert.equal(this.mode, 'p2p');
    messageReferenceSchema.parse(remoteSessionId);
    const control = nativeScreenP2pControlSchema.parse(value);
    assert.equal(control.channelId, this.channelId);
    assert.equal(control.callId, this.source.instanceId);
    if (this.role === 'receive') assert.equal(remoteSessionId, this.publisherSessionId);
    const bytes = Buffer.byteLength(JSON.stringify(control));
    assert.ok(this.pendingControlCount < 128 && this.pendingControlBytes + bytes <= 4 * 1024 * 1024,
      'Native screen signaling exceeded its bounded admission queue.');
    this.pendingControlCount++;
    this.pendingControlBytes += bytes;
    try {
      await this.ready;
      this.abort.signal.throwIfAborted();
      // The other process can publish while this engine is still opening.
      // Waiting for preparation, not full negotiation, avoids both lost offers and a signaling deadlock.
      await within(this.peerReady(remoteSessionId).promise, 15000, 'The native screen peer did not finish preparation.');
      this.abort.signal.throwIfAborted();
      return await this.broker.receive(remoteSessionId, control);
    } finally {
      this.pendingControlCount--;
      this.pendingControlBytes -= bytes;
    }
  }

  peerReady(remoteSessionId) {
    let ready = this.peerReadiness.get(remoteSessionId);
    if (!ready) {
      assert.ok(this.peerReadiness.size < 64);
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      void promise.catch(() => {});
      ready = { promise, resolve, reject };
      this.peerReadiness.set(remoteSessionId, ready);
    }
    return ready;
  }

  async closePeer(remoteSessionId) {
    assert.equal(this.mode, 'p2p');
    this.peerReadiness.get(remoteSessionId)?.reject(cancelled());
    this.peerReadiness.delete(remoteSessionId);
    this.connections.delete(remoteSessionId);
    this.refreshCapture();
    await this.transport.closePeer(remoteSessionId);
  }

  async stopWatching() {
    assert.equal(this.role, 'receive');
    await this.ready;
    const version = this.watchVersion;
    this.watchVersion = null;
    await this.broker.stopWatching(this.publisherSessionId, this.source.shareId, version);
    if (this.mode === 'sfu') this.routes.setWatching(this.publisherSessionId, this.source.shareId, null);
  }

  async addRemoteProducer(value) {
    assert.equal(this.mode, 'sfu');
    assert.equal(this.role, 'receive');
    await this.ready;
    this.abort.signal.throwIfAborted();
    const metadata = nativeScreenRenditionSchema.parse(value.appData?.nativeScreen);
    assert.equal(value.channelId, this.channelId);
    assert.equal(value.producerSessionId, this.publisherSessionId);
    assert.equal(value.appData.shareId, this.source.shareId);
    assert.equal(metadata.sourceInstanceId, this.source.instanceId);
    assert.equal(screenShareProfileKey(metadata.video), screenShareProfileKey(this.profile));
    if (value.kind === 'audio') assert.ok(this.audio && [...this.broker.remoteProducers.values()]
      .some(video => video.kind === 'video' && video.appData.nativeScreen?.pipelineId === metadata.pipelineId),
    'Native audio must belong to the exact watched video rendition.');
    this.broker.registerRemoteProducer(value, this.source.instanceId);
    const consumed = await this.broker.consume(value.producerId, this.watchVersion);
    this.abort.signal.throwIfAborted();
    if (value.kind === 'audio') {
      this.audioConsumerId = consumed.consumerId;
      await this.broker.setConsumerVolume(consumed.consumerId, this.audioVolume);
      await this.broker.setAudioMuted(consumed.consumerId, this.audioMuted);
    } else await this.broker.setConsumerEnabled(consumed.consumerId, true);
  }

  async setAudioPreferences({ muted, volume, sinkId }) {
    assert.equal(this.role, 'receive');
    assert.equal(typeof muted, 'boolean');
    assert.ok(Number.isFinite(volume) && volume >= 0 && volume <= 2);
    // Applying mute or volume renegotiates the audio Watch with the publisher (P2P) or the SFU:
    // an output-device change or a repeated preference must not do it again.
    const changed = !this.audioApplied || muted !== this.audioMuted || volume !== this.audioVolume;
    this.audioMuted = muted; this.audioVolume = volume;
    if (changed) this.audioApplied = false;
    if (!this.audio || this.closing) return;
    await this.ready;
    this.abort.signal.throwIfAborted();
    if (sinkId !== undefined) await this.audioOutput.owner.setSinkId(sinkId);
    this.abort.signal.throwIfAborted();
    if (!changed) return;
    // The latest preferences win over a call that waited behind an output change.
    if (this.mode === 'p2p' && this.broker.getPeer(this.publisherSessionId)) {
      await this.broker.setAudioVolume(this.publisherSessionId, this.source.shareId, this.audioVolume);
      await this.broker.setAudioMuted(this.publisherSessionId, this.source.shareId, this.audioMuted);
    } else if (this.mode === 'sfu' && this.audioConsumerId) {
      await this.broker.setConsumerVolume(this.audioConsumerId, this.audioVolume);
      await this.broker.setAudioMuted(this.audioConsumerId, this.audioMuted);
    } else return;
    this.audioApplied = true;
  }

  async removeRemoteProducer(producerId) {
    assert.equal(this.mode, 'sfu');
    await this.broker.removeRemoteProducer({ channelId: this.channelId, producerId });
    if (![...this.broker.activeConsumers.values()].some(record => record.nativeId === this.audioConsumerId))
      this.audioConsumerId = null;
  }

  async stats() {
    const capture = this.host?.ready && !this.host.stopping ? await this.host.getStats() : null;
    const rtc = this.engine.refreshSnapshot ? await this.engine.refreshSnapshot() : this.engine.snapshot();
    return { ...this.snapshot(), capture, rtc };
  }

  failureDiagnostics() {
    return decoderFailureObservations(this.engine.snapshot());
  }

  diagnostics() {
    if (this.diagnosticsWork) return this.diagnosticsWork;
    const work = this.readDiagnostics();
    this.diagnosticsWork = work;
    const settled = () => { if (this.diagnosticsWork === work) this.diagnosticsWork = null; };
    void work.then(settled, settled);
    return work;
  }

  async readDiagnostics() {
    this.abort.signal.throwIfAborted();
    if (this.stopRequested || this.closing) throw cancelled();
    const requests = this.mode === 'p2p'
      ? [...this.connections.keys()].filter(remote => this.broker.getPeer(remote)?.status === 'open')
        .map(remote => this.broker.getStats(remote))
      : (this.role === 'publish' ? this.publication ? [this.publication.producerId] : []
        : [...this.broker.activeConsumers.values()].filter(record => record.ready && !record.closing
          && record.remote.kind === 'video').map(record => record.nativeId))
        .map(id => this.broker.getStats(id));
    const rtp = [];
    let readErrors = 0, decoders = [];
    const results = await Promise.allSettled(requests);
    this.abort.signal.throwIfAborted();
    if (this.stopRequested || this.closing) throw cancelled();
    const snapshot = this.role === 'receive'
      ? this.engine.refreshSnapshot ? await this.engine.refreshSnapshot() : this.engine.snapshot() : null;
    if (snapshot?.state === 'closing' || snapshot?.state === 'closed' || snapshot?.process?.exited) throw cancelled();
    for (const result of results) {
      try {
        if (result.status === 'rejected') throw result.reason;
        rtp.push({ id: result.value.id, reports: rtpReports(result.value.reports) });
      } catch (error) { readErrors++; this.onDiagnostic(error); }
    }
    this.abort.signal.throwIfAborted();
    if (this.role === 'receive') {
      try {
        // The actor publishes its first control snapshot after ready; no worker exists yet.
        if (snapshot?.mf === null && snapshot.failure === null && snapshot.activeReceiverRoutes === 0
          && !this.firstFrame && (snapshot.state === 'starting' || snapshot.state === 'ready')) readErrors++;
        else decoders = decoderObservations(snapshot?.mf);
      }
      catch (error) { readErrors++; this.onDiagnostic(error); }
    }
    return nativeScreenEndpointDiagnosticsSchema.parse({
      pipelineId: this.pipelineId, profile: this.profile, readErrors, rtp, decoders,
    });
  }

  snapshot() {
    return {
      role: this.role, mode: this.mode, pipelineId: this.pipelineId, profile: this.profile,
      captureState: this.captureState, captureMode: this.captureMode,
      demand: this.demand, previewDemand: this.previewDemand, closing: this.closing,
      nativeClosed: this.nativeClosed, closed: this.closed, capturePid: this.host?.child?.pid ?? null,
      flow: this.flow?.snapshot() ?? null, captureRetirement: this.host?.snapshot() ?? null,
      gameCaptureRetirement: this.gameCaptureRetirement ?? null,
      presentation: this.presentation?.getStats() ?? null, routes: this.routes?.snapshot() ?? null,
      audioInput: this.pcm?.getStats() ?? null, audioOutput: this.audioOutput?.owner.getStats() ?? null,
      errors: this.errors.map(error => ({ code: error.code ?? null, message: error.message })),
    };
  }

  close() {
    if (endpointOwners.get(this).fullyRetired) return Promise.resolve(this.snapshot());
    if (this.closeWork) return this.closeWork;
    this.stopRequested = true;
    this.presentation?.stopAccepting();
    this.pcm?.stopAccepting();
    this.refreshCapture();
    // Cancelling a native produce while its signaling callback is awaiting RPC
    // invalidates respond() and destroys its transport. Drain admitted demand
    // first; no new phase or media input can start after the stop request.
    const admitted = [...this.demandWork];
    if (this.pcm?.packetTail) admitted.push(this.pcm.packetTail);
    const work = this.mode === 'sfu' && admitted.length > 0
      ? within(Promise.allSettled(admitted), 15000,
        'Native SFU admission is still pending; endpoint ownership is retained.').then(() => this.beginClose())
      : this.beginClose();
    this.closeWork = work;
    void work.catch(() => { if (this.closeWork === work) this.closeWork = null; });
    return work;
  }

  beginClose() {
    this.closing = true;
    this.timers.clearTimeout(this.transportGrace);
    this.transportGrace = null;
    this.outbox?.close();
    this.demand = 0;
    this.previewDemand = false;
    this.captureState = 'stopping';
    this.presentation?.stopAccepting();
    this.refreshCapture();
    this.abort.abort(cancelled());
    for (const ready of this.peerReadiness.values()) ready.reject(cancelled());
    this.pcm?.stopAccepting();
    this.pcm?.beginCaptureStop();
    return this.retire();
  }

  async retire() {
    const errors = [];
    const collect = async work => {
      try { await work; }
      catch (error) { if (error.name !== 'AbortError') errors.push(error); }
    };
    await Promise.all([
      collect(this.flow?.close()), collect(this.stopCaptureHost(this.host)),
      collect(this.transport ? within(this.transport.close(), 15000, 'Native screen transport retirement timed out.') : undefined),
      collect(this.audioOutput?.owner.stop()),
    ]);
    await collect(this.pcm?.stop());
    // Never invalidate a texture still owned by Chromium, even after a transport error.
    await this.presentation?.stop();
    const closing = this.commands.closeEngine();
    const audioClosed = this.audioOutput?.owner.finishAfterEngineClose(closing);
    if (audioClosed) void audioClosed.catch(() => {});
    await within(closing, 15000, 'Native screen engine retirement timed out.');
    assertNativeRtcEngineClosed(this.commands, this.engine);
    this.flow?.finishAfterEngineClose(this.commands);
    let transportRetired = !this.transport, operationsRetired = false;
    if (this.transport) await collect(this.transport.finishAfterEngineClose(closing).then(() => { transportRetired = true; }));
    await collect(this.pcm?.finishAfterEngineClose(closing));
    await collect(audioClosed);
    if (this.audioOutput) assertNativeAudioOutputStopped(this.audioOutput.owner, this.engine);
    await collect(within(Promise.allSettled([...this.pending]), 15000,
      'Native screen operations retained ownership after engine closure.').then(() => { operationsRetired = true; }));
    if (this.host) {
      await collect(this.stopCaptureHost(this.host));
      const host = this.host.snapshot();
      if (host.nativeClosed !== true) {
        const unproven = Object.assign(new Error('The native capture host did not prove retirement.'),
          { code: 'ERR_SCREEN_CAPTURE_RETIREMENT' });
        errors.push(unproven);
        // Only a host the OS has not yet reported as exited can still own capture, encoder or hook
        // resources. Once it exited (e.g. it crashed while retiring a hung encoder), the missing
        // evidence is reported, but pinning the share would block Stop and every new share.
        if (host.closed !== true || !host.processExit) throw new AggregateError([...new Set(errors)], unproven.message);
      }
    }
    assert.equal(this.flow?.inFlight.size ?? 0, 0, 'Encoded native copies survived engine closure.');
    if (this.presentation) assert.equal(this.presentation.getStats().outstandingLeases, 0);
    assert.equal(this.pcm?.getStats().outstanding ?? 0, 0);
    if (this.pcm?.capture) assert.equal(this.pcm.getStats().subscription.detached, true);
    this.nativeClosed = true;
    this.captureState = 'closed';
    if (operationsRetired) await collect(this.removeOwnedDirectory());
    const locallyRetired = operationsRetired && (!this.directoryCreated || this.directoryRemoved === true);
    endpointOwners.get(this).locallyRetired = locallyRetired;
    this.closed = transportRetired && locallyRetired;
    endpointOwners.get(this).fullyRetired = this.closed;
    if (errors.length) throw new AggregateError([...new Set(errors)], 'Native screen retirement reported failures.');
    this.observe({ type: 'closed' });
    return this.snapshot();
  }

  async removeOwnedDirectory() {
    if (!this.directoryCreated || this.directoryRemoved) return;
    const directory = await fs.lstat(this.runDirectory);
    assert.ok(directory.isDirectory() && !directory.isSymbolicLink());
    assert.equal((await fs.realpath(this.runDirectory)).toLowerCase(), path.resolve(this.runDirectory).toLowerCase());
    assert.equal(path.dirname(this.runDirectory), this.captureDirectory);
    assert.equal(path.basename(this.runDirectory), `monky-screen-capture-${this.runId}`);
    const entries = await fs.readdir(this.runDirectory);
    if (entries.length) {
      const marker = JSON.parse(await fs.readFile(path.join(this.runDirectory, '.monky-screen-capture-owner'), 'utf8'));
      assert.equal(marker.runId, this.runId);
      assert.equal(marker.parentProcessId, process.pid);
      assert.equal(marker.helperProcessId, this.host?.child?.pid);
    }
    await fs.rm(this.runDirectory, { recursive: true });
    this.directoryRemoved = true;
  }
}

function assertNativeScreenEndpointLocallyClosed(endpoint) {
  const owner = endpointOwners.get(endpoint);
  assert.ok(owner?.locallyRetired, 'The original native screen endpoint still retains local media ownership.');
  assertNativeRtcEngineClosed(owner.commands, owner.engine);
}

module.exports = { NativeScreenEndpoint, assertNativeScreenEndpointLocallyClosed };
