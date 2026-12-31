const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

// Regression: the transmitted voice must follow the microphone, not the output
// device's audio clock. A slow output clock used to make Web Audio drop
// microphone samples, so the voice arrived late, robotic and cut.
if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `voice-capture-clock-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_VOICE_CLOCK_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', error => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', code => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_VOICE_CLOCK_PROFILE);
  // The fake microphone is paced by its own capture timer, like a physical device.
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.on('window-all-closed', () => {});
  let vite;
  let window;
  let timeout;
  const finish = async code => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'), logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{
        name: 'voice-clock-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url === '/__speech_fixture__') {
              response.setHeader('Content-Type', 'audio/wav');
              response.end(fs.readFileSync(path.join(__dirname, 'fixtures', 'speech-vad.wav')));
              return;
            }
            if (request.url !== '/__voice_clock__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><body></body></html>');
          });
        },
      }],
    });
    const httpServer = vite.httpServer;
    if (!httpServer) throw new Error('Missing Vite server');
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => { httpServer.removeListener('error', reject); resolve(); });
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing Vite listener');
    window = new BrowserWindow({
      width: 320, height: 240, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('console-message', ({ message }) => {
      if (message.startsWith('[voice clock]') || /speech|Speech|onnx|ONNX/.test(message)) console.log(message);
    });
    timeout = setTimeout(() => { console.error('Voice capture clock smoke timed out'); void finish(1); }, 120_000);
    await window.loadURL(`http://127.0.0.1:${address.port}/__voice_clock__`);
    // A minimized window loses the high resolution timer that paces timer-driven audio output.
    window.minimize();
    const checks = await window.webContents.executeJavaScript(
      `(${runVoiceCaptureClockSmoke.toString()})().catch(error => { throw new Error(error?.stack || error?.message || String(error)); })`,
      true,
    );
    console.log(`Voice capture clock smoke: ${checks} checks passed`);
    const { build } = await import('vite');
    const offlineRoot = path.join(app.getPath('userData'), 'offline');
    await build({
      configFile: path.join(clientRoot, 'vite.config.ts'), root: clientRoot, logLevel: 'error',
      build: {
        outDir: offlineRoot, emptyOutDir: true,
        rollupOptions: { input: path.join(__dirname, 'fixtures', 'speechOffline.html') },
      },
    });
    const external = [];
    window.webContents.session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      (details, callback) => { external.push(details.url); callback({ cancel: true }); },
    );
    await window.loadFile(path.join(offlineRoot, 'test', 'fixtures', 'speechOffline.html'));
    const probability = await window.webContents.executeJavaScript('window.speechOfflineReady', true);
    if (!Number.isFinite(probability) || probability >= 0.5 || external.length) {
      throw new Error(`Offline WASM inference failed: ${probability}, external requests: ${external.join(', ')}`);
    }
    console.log('Offline speech detection: bundled file:// model, WASM, module and silence inference passed');
    await finish(0);
  }).catch(async error => { console.error(error); await finish(1); });
}

async function runVoiceCaptureClockSmoke() {
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const NativeAudioContext = window.AudioContext;
  // Without an output device the context renders on a renderer timer, which
  // falls to about 2/3 of real time while the window is minimized: the slow
  // output clock seen in the field reports.
  window.AudioContext = class extends NativeAudioContext {
    constructor(options = {}) { super({ ...options, sinkId: { type: 'none' } }); }
  };
  const [{ audioProcessor: audio }, { voiceStore: voice }, { settingsStore: settings }] = await Promise.all([
    import('/core/AudioProcessor.ts'), import('/stores/voiceStore.ts'), import('/stores/settingsStore.ts'),
  ]);
  settings.inputMode = 'voice_activity';
  settings.selectedMicrophoneId = '';
  voice.currentVoiceChannelId = 'clock-room';
  voice.isMuted = voice.isDeafened = voice.serverMuted = voice.serverDeafened = false;
  audio.init();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  /** Fraction of real time delivered by `track`, and by the processing context's clock, over `ms`. */
  const measure = async (track, context, ms) => {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    let samples = 0;
    let started = 0;
    let contextStart = 0;
    let stopped = false;
    const pump = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        if (started) samples += value.numberOfFrames * 48000 / value.sampleRate;
        value.close();
        if (stopped) return;
      }
    })();
    await wait(1000);
    started = performance.now();
    contextStart = context.currentTime;
    await wait(ms);
    const elapsed = (performance.now() - started) / 1000;
    const contextRate = (context.currentTime - contextStart) / elapsed;
    stopped = true;
    await reader.cancel();
    await pump;
    return { delivered: samples / 48000 / elapsed, contextRate };
  };

  /**
   * Fraction of real time WebRTC actually takes from `track` for sending: the
   * media-source counter behind the voice-quality log's micCapturePct.
   */
  const measureSent = async (track, ms) => {
    const sender = new RTCPeerConnection();
    const receiver = new RTCPeerConnection();
    try {
      sender.onicecandidate = ({ candidate }) => { if (candidate) void receiver.addIceCandidate(candidate); };
      receiver.onicecandidate = ({ candidate }) => { if (candidate) void sender.addIceCandidate(candidate); };
      sender.addTrack(track, new MediaStream([track]));
      await sender.setLocalDescription();
      await receiver.setRemoteDescription(sender.localDescription);
      await receiver.setLocalDescription();
      await sender.setRemoteDescription(receiver.localDescription);
      const source = async () => {
        const stats = await sender.getStats();
        for (const report of stats.values()) {
          if (report.type === 'media-source' && report.kind === 'audio') return report;
        }
        return null;
      };
      await wait(1000);
      const first = await source();
      await wait(ms);
      const last = await source();
      if (!first || !last) return 0;
      return (last.totalSamplesDuration - first.totalSamplesDuration) / ((last.timestamp - first.timestamp) / 1000);
    } finally {
      sender.close();
      receiver.close();
    }
  };

  for (const mode of ['gtcrn', 'rnnoise', 'off']) {
    settings.noiseSuppressionMode = mode;
    await audio.startMicrophone();
    const output = audio.getLocalAudioStream().getAudioTracks()[0];
    check(output !== audio.getRawMicrophoneStream().getAudioTracks()[0] && output.enabled && voice.microphoneOpen,
      `${mode}: the processed microphone is open`);
    const { delivered, contextRate } = await measure(output, audio.audioContext, 4000);
    const sent = await measureSent(output, 4000);
    console.log(`[voice clock] ${mode}: transmitted ${(delivered * 100).toFixed(1)}%, sent ${(sent * 100).toFixed(1)}%, output clock ${(contextRate * 100).toFixed(1)}%`);
    check(delivered > 0.95 && delivered < 1.05,
      `${mode}: transmitted voice keeps the microphone's pace (${(delivered * 100).toFixed(1)}%)`);
    // WebRTC must take every processed sample: chunks that change size used to reset its 10 ms buffer and drop a quarter of the voice.
    check(sent > 0.95 && sent < 1.05, `${mode}: WebRTC sends all of the processed voice (${(sent * 100).toFixed(1)}%)`);
    audio.stopMicrophone();
  }

  // Browsers without MediaStreamTrackProcessor keep a working Web Audio chain.
  const Generator = window.MediaStreamTrackGenerator;
  delete window.MediaStreamTrackGenerator;
  try {
    settings.noiseSuppressionMode = 'rnnoise';
    await audio.startMicrophone();
    const output = audio.getLocalAudioStream().getAudioTracks()[0];
    check(audio.chain.pipeline === 'webaudio' && audio.chain.suppression === 'rnnoise' && output.readyState === 'live'
      && voice.microphoneOpen, 'Without MediaStreamTrackGenerator the Web Audio chain still processes the microphone');
    audio.stopMicrophone();
    check(output.readyState === 'ended', 'The fallback chain releases its output track');
  } finally {
    window.MediaStreamTrackGenerator = Generator;
  }
  settings.noiseSuppressionMode = 'off';
  settings.speechDetectionEnabled = true;
  await audio.startMicrophone();
  const smartOutput = audio.getLocalAudioStream().getAudioTracks()[0];
  console.log('[voice clock] smart microphone ready');
  const smartRate = await measure(smartOutput, audio.audioContext, 2000);
  check(smartRate.delivered > 0.95 && smartRate.delivered < 1.05,
    'Smart detection keeps fixed, microphone-paced chunks');
  const smartSent = await measureSent(smartOutput, 2000);
  console.log('[voice clock] smart RTP measurement complete');
  check(smartSent > 0.95 && smartSent < 1.05, 'WebRTC accepts all chunks from smart voice capture');
  const { appEvents } = await import('/core/EventBus.ts');
  const liveChain = audio.chain;
  const originalGate = liveChain.setGate.bind(liveChain);
  const gateCalls = [];
  liveChain.setGate = open => { gateCalls.push(open); originalGate(open); };
  try {
    voice.currentVoiceChannelId = 'clock-next-room';
    appEvents.emit('voice.channel_changed');
    check(gateCalls.includes(false) && voice.microphoneOpen,
      'Moving an open smart microphone to another room discards the old buffered window');
  } finally {
    liveChain.setGate = originalGate;
    voice.currentVoiceChannelId = 'clock-room';
    appEvents.emit('voice.channel_changed');
  }
  audio.stopMicrophone();
  settings.speechDetectionEnabled = false;

  // Real speech through both production gates, using a locally synthesized, non-personal fixture.
  const { createMicrophoneChain } = await import('/core/voiceCapture/microphoneChain.ts');
  for (const fallback of [false, true]) {
    console.log(`[voice clock] quiet speech fixture: ${fallback ? 'webaudio' : 'worker'}`);
    const context = new NativeAudioContext({ sampleRate: 48000 });
    const decoded = await context.decodeAudioData(await (await fetch('/__speech_fixture__')).arrayBuffer());
    const input = context.createBuffer(1, decoded.length + 96000, 48000);
    const data = input.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.003 * Math.sin(2 * Math.PI * 80 * i / 48000);
    const speech = decoded.getChannelData(0);
    for (let i = 0; i < speech.length; i++) data[48000 + i] += speech[i] * 0.15;
    const source = context.createBufferSource();
    source.buffer = input;
    const destination = context.createMediaStreamDestination();
    const sustain = context.createConstantSource();
    sustain.offset.value = 0;
    sustain.connect(destination);
    sustain.start();
    source.connect(destination);
    if (fallback) delete window.MediaStreamTrackGenerator;
    let failed = false;
    const chain = createMicrophoneChain(destination.stream, {
      volume: 100, gate: true, speechDetection: true, onFailure: () => { failed = true; },
    });
    window.MediaStreamTrackGenerator = Generator;
    let reader;
    try {
      await chain.start(fallback ? 'rnnoise' : 'off');
      console.log('[voice clock] speech fixture model ready');
      check(chain.pipeline === (fallback ? 'webaudio' : 'worker'), 'The intended production capture path is used');
      reader = new MediaStreamTrackProcessor({ track: chain.output.getAudioTracks()[0] }).readable.getReader();
      await context.resume();
      await chain.context.resume();
      source.start();
      const startedAt = context.currentTime;
      let count = 0;
      let leadingSamples = 0;
      let speechEnergy = 0;
      let leadingEnergy = 0;
      let trailingEnergy = 0;
      const wanted = input.length + 48000;
      while (count < wanted) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Speech fixture output ended early');
        const samples = new Float32Array(value.numberOfFrames);
        value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
        if (!fallback) check(samples.length === 480, 'Smart capture always emits exactly 10 ms chunks');
        value.close();
        // The fixture speaks after one second. A busy runner drops output samples, so counting them
        // would already reach the speech; what was read before the input got there cannot contain it.
        const beforeSpeech = context.currentTime - startedAt < 1;
        if (beforeSpeech) leadingSamples += samples.length;
        for (const sample of samples) {
          if (beforeSpeech) leadingEnergy += sample * sample;
          if (count > wanted - 24000) trailingEnergy += sample * sample;
          speechEnergy += sample * sample;
          count++;
        }
      }
      console.log(`[voice clock] speech fixture captured: energy ${speechEnergy}, leading ${leadingEnergy}, trailing ${trailingEnergy}`);
      check(!failed, 'The real WASM model processes speech without a fallback or worker failure');
      check(speechEnergy > 0.05, `Quiet speech survives intelligent gating (${speechEnergy})`);
      check(leadingSamples > 0, 'The fixture is heard before the utterance starts');
      check(leadingEnergy < 1e-8 && trailingEnergy < 1e-8, 'Non-speech fan noise is gated before and after the utterance');
      chain.setGate(false);
      chain.setGate(true);
      for (let i = 0; i < 30; i++) {
        const { value } = await reader.read();
        const samples = new Float32Array(value.numberOfFrames);
        value.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
        value.close();
        check(samples.every(sample => Math.abs(sample) < 1e-6), 'Permission reset cannot replay the buffered utterance');
      }
    } finally {
      await reader?.cancel();
      chain.destroy();
      source.disconnect();
      sustain.stop();
      sustain.disconnect();
      destination.stream.getTracks().forEach(track => track.stop());
      await context.close();
    }
  }
  window.AudioContext = NativeAudioContext;
  // A failed neural model must stop capture, not silently reopen the old level gate.
  const { loadSpeechAssets } = await import('/audio/speechAssets.ts');
  const assets = await loadSpeechAssets();
  const model = assets.model;
  settings.speechDetectionEnabled = false;
  settings.noiseSuppressionMode = 'off';
  await audio.startMicrophone();
  try {
    const cancelled = new AbortController();
    const selection = audio.setSpeechDetection(true, cancelled.signal);
    cancelled.abort();
    let aborted = false;
    try { await selection; }
    catch (error) { aborted = error.name === 'AbortError'; }
    check(aborted && voice.microphoneOpen && !audio.speechDetection,
      'Closing settings during activation cancels the selection and restores the previous live microphone');
    assets.model = new ArrayBuffer(8);
    let rejected = false;
    try { await audio.setSpeechDetection(true); }
    catch { rejected = true; }
    check(rejected && !voice.microphoneOpen && !audio.getLocalAudioStream().getAudioTracks()[0].enabled,
      'A corrupt model rejects activation and closes transmission without a level-based fallback');
    check(voice.currentVoiceChannelId === 'clock-room', 'Detector failure preserves the listening session');
    assets.model = model;
    await audio.setSpeechDetection(false);
    check(voice.microphoneOpen, 'Explicitly disabling the failed detector restores the original level-based mode');
  } finally {
    assets.model = model;
    audio.stopMicrophone();
  }
  return checks;
}
