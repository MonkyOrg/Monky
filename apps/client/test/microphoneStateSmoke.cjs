const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `microphone-state-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_MICROPHONE_TEST_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', (error) => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', (code) => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_MICROPHONE_TEST_PROFILE);
  app.on('window-all-closed', () => {});
  let vite;
  let window;
  let timeout;
  const finish = async (code) => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
      plugins: [{
        name: 'microphone-state-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__microphone_state__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><body></body></html>');
          });
        },
      }],
    });
    const httpServer = vite.httpServer;
    if (!httpServer) throw new Error('Missing Vite HTTP server');
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => { httpServer.removeListener('error', reject); resolve(); });
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing Vite listener');
    window = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    timeout = setTimeout(() => { console.error('Microphone state smoke timed out'); void finish(1); }, 45_000);
    await window.loadURL(`http://127.0.0.1:${address.port}/__microphone_state__`);
    const checks = await window.webContents.executeJavaScript(`(${runMicrophoneStateSmoke.toString()})()`, true);
    console.log(`Microphone state smoke: ${checks} checks passed`);
    await finish(0);
  }).catch(async (error) => { console.error(error); await finish(1); });
}

async function runMicrophoneStateSmoke() {
  const [{ audioProcessor: audio }, { voiceStore: voice, VoiceStore }, { settingsStore: settings },
    { appEvents }, routing, { soundEffects }, controls] = await Promise.all([
    import('/core/AudioProcessor.ts'), import('/stores/voiceStore.ts'), import('/stores/settingsStore.ts'),
    import('/core/EventBus.ts'), import('/core/sessionRouting.ts'), import('/core/SoundEffects.ts'),
    import('/core/voiceControls.ts'),
  ]);
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  // Importing has no side effects (R-MEDIA-3): the main window starts push-to-talk and the gate.
  audio.init();
  const state = (open, pressed, message) => {
    check(voice.microphoneOpen === open && voice.pttPressed === pressed,
      `${message}: got open=${voice.microphoneOpen}, pressed=${voice.pttPressed}`);
  };
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Voice detection polls on a timer that a loaded CI runner delays: wait for the outcome, with a deadline.
  const eventually = async (condition) => {
    for (let attempt = 0; attempt < 200 && !condition(); attempt++) await delay(10);
    return condition();
  };
  const input = new AudioContext();
  const source = input.createMediaStreamDestination();
  // Real browser MediaStreamTracks, but no physical capture, speakers or native key injection.
  navigator.mediaDevices.getUserMedia = async () => source.stream.clone();
  let tones = 0;
  soundEffects.playPttTone = () => { tones++; };
  voice.isMuted = false;
  voice.isDeafened = false;
  voice.serverMuted = false;
  voice.serverDeafened = false;
  settings.noiseSuppressionEnabled = false;
  settings.inputMode = 'voice_activity';
  settings.pttReleaseDelay = 80;
  audio.setMuted(false);
  audio.setDeafened(false);
  let notifications = 0;
  const off = appEvents.on('voice.microphone_updated', () => { notifications++; });
  const offSpeaking = appEvents.on('local.speaking', controls.updateLocalSpeaking);
  try {
    state(false, false, 'no microphone');
    settings.inputMode = 'push_to_talk';
    appEvents.emit('settings.updated');
    audio.handlePttState(true);
    check(!voice.isSpeaking && !voice.pttPressed && !audio.getLocalAudioStream(),
      'PTT outside a call must not activate speaking or the held-key indicator');
    check(tones === 0, 'PTT outside a call does not play a transmission cue');
    audio.handlePttState(false);
    settings.inputMode = 'voice_activity';
    appEvents.emit('settings.updated');
    voice.setChannel('microphone-state-fixture');
    // iOS leaves resume() pending until a touch; a reconnect has none, and the call waits for this microphone.
    // Safari has no MediaStreamTrackProcessor, so its microphone goes through the Web Audio chain.
    const resume = AudioContext.prototype.resume;
    const processor = window.MediaStreamTrackProcessor;
    AudioContext.prototype.resume = () => new Promise(() => {});
    window.MediaStreamTrackProcessor = undefined;
    try {
      check(await Promise.race([audio.startMicrophone().then(() => true), delay(2000).then(() => false)]),
        'a microphone opened without a user gesture does not wait for the browser to allow audio');
    } finally {
      AudioContext.prototype.resume = resume;
      window.MediaStreamTrackProcessor = processor;
    }
    state(true, false, 'voice activation opens live tracks even in silence');
    const before = notifications;
    audio.applyTrackEnabled();
    audio.applyTrackEnabled();
    check(notifications === before, 'unchanged microphone state is deduplicated');
    voice.setSpeaking(true);
    voice.setSpeaking(false);
    state(true, false, 'VAD does not control microphone availability');
    check(audio.chain.gateOpen === false, 'voice activity transmits nothing before it hears a voice');
    let samples = 0;
    audio.analyser.getByteFrequencyData = (buffer) => { samples++; buffer.fill(100); };
    check(await eventually(() => voice.isSpeaking), 'audible voice activates speaking in an unmuted live call');
    check(audio.chain.gateOpen === true, 'a detected voice opens transmission');
    audio.analyser.getByteFrequencyData = (buffer) => { samples++; buffer.fill(0); };
    await delay(120);
    check(voice.isSpeaking && audio.chain.gateOpen === true, 'a short pause keeps transmitting, so word endings are not cut');
    check(await eventually(() => !voice.isSpeaking && audio.chain.gateOpen === false), 'silence past the release tail stops transmitting');
    check(voice.microphoneOpen && audio.rawMicStream.getAudioTracks().every((track) => track.enabled),
      'the gate never disables the capture that voice detection reads');
    audio.analyser.getByteFrequencyData = (buffer) => { samples++; buffer.fill(100); };
    check(await eventually(() => voice.isSpeaking && audio.chain.gateOpen === true), 'speaking again reopens transmission');
    voice.setChannel(null);
    state(false, false, 'leaving the channel immediately closes the call microphone');
    check(!voice.isSpeaking && audio.getInputLevel() === -1, 'leaving clears speech and disables call-level readings');
    const outsideSamples = samples;
    appEvents.emit('local.speaking', true);
    await delay(90);
    check(!voice.isSpeaking && samples === outsideSamples, 'late speech events and analyser frames cannot activate an outside-call indicator');
    voice.setChannel('microphone-state-fixture');
    check(await eventually(() => voice.isSpeaking), 'returning to a valid voice-activity call resumes speech detection');
    audio.setMuted(true);
    check(!voice.isSpeaking, 'muting immediately clears active VAD without waiting for its next frame');
    audio.setMuted(false);

    settings.inputMode = 'push_to_talk';
    appEvents.emit('settings.updated');
    state(false, false, 'PTT starts closed');
    check(audio.chain.gateOpen === false, 'PTT starts with its permission gate closed, discarding buffered audio');
    audio.handlePttState(true);
    check(audio.chain.gateOpen === true, 'PTT press opens transmission without waiting for voice detection');
    state(true, true, 'PTT press opens input and output tracks');
    check(voice.isSpeaking, 'PTT speech becomes active only after the media gate opens');
    check(audio.rawMicStream.getAudioTracks().every((track) => track.enabled), 'raw input enabled');
    check(audio.getLocalAudioStream().getAudioTracks().every((track) => track.enabled), 'output enabled');
    audio.handlePttState(false);
    state(true, false, 'release tail stays open without showing held key');
    const tail = audio.pttReleaseTimeout;
    audio.handlePttState(false);
    check(audio.pttReleaseTimeout === tail, 'duplicate native/window releases do not extend tail');
    await delay(120);
    state(false, false, 'release delay closes tracks');
    check(!voice.isSpeaking, 'ending the PTT release tail also ends speaking');
    const previousPttKey = settings.pttKey;
    settings.pttKey = { code: 'KeyV', display: 'V', keyType: 'keyboard' };
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', key: 'v' }));
      state(true, true, 'a key held in the focused window opens push-to-talk');
      window.dispatchEvent(new Event('blur'));
      state(true, false, 'leaving the window releases a key only the window saw, whose release it will never receive');
      await delay(120);
      state(false, false, 'and the release tail closes the microphone');
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', key: 'v' }));
      audio.handlePttState(true, 'global');
      window.dispatchEvent(new Event('blur'));
      state(true, true, 'a key the global hook still sees held keeps transmitting outside the window');
      audio.handlePttState(false, 'global');
      await delay(120);
      state(false, false, 'the global release ends it');
    } finally {
      settings.pttKey = previousPttKey;
    }
    audio.handlePttState(true);
    audio.handlePttState(false);
    voice.setChannel(null);
    check(!voice.isSpeaking && audio.pttReleaseTimeout === null, 'leaving during a PTT tail immediately clears speech and cancels the tail');
    const stoppedTones = tones;
    audio.handlePttState(true);
    await delay(120);
    state(false, false, 'PTT cannot reopen a departed channel');
    check(tones === stoppedTones, 'outside-call input cannot revive PTT audio cues');
    voice.setChannel('microphone-state-fixture');
    state(false, false, 'rejoining does not inherit a key held outside the call');

    audio.handlePttState(true);
    audio.handlePttState(false);
    audio.handlePttState(true);
    await delay(120);
    state(true, true, 'repress cancels release timeout');
    audio.setMuted(true);
    state(false, false, 'muting a held key clears gate without a release timer');
    audio.handlePttState(false);
    audio.setMuted(false);
    state(false, false, 'release while muted cannot latch on unmute');
    audio.handlePttState(true);
    audio.handlePttState(false);
    audio.setMuted(true);
    audio.setMuted(false);
    await delay(120);
    state(false, false, 'mute cancels pending release tail');

    for (const flag of ['isMuted', 'isDeafened', 'serverMuted', 'serverDeafened']) {
      audio.handlePttState(true);
      voice[flag] = true;
      audio.applyTrackEnabled();
      state(false, false, `${flag} closes and clears held state`);
      audio.handlePttState(false);
      voice[flag] = false;
      audio.applyTrackEnabled();
      state(false, false, `${flag} release cannot reopen PTT`);
    }
    audio.handlePttState(true);
    audio.setDeafened(true);
    state(false, false, 'local deafen closes held PTT');
    audio.setDeafened(false);
    audio.setMuted(false);
    state(false, false, 'undeafen does not restore stale PTT');

    audio.handlePttState(true);
    settings.inputMode = 'voice_activity';
    appEvents.emit('settings.updated');
    state(true, false, 'switching to voice activity clears held key');
    settings.inputMode = 'push_to_talk';
    appEvents.emit('settings.updated');
    state(false, false, 'switching back never restores held gate');
    audio.handlePttState(true);
    audio.stopMicrophone();
    state(false, false, 'stopping held PTT resets UI');
    audio.handlePttState(true);
    check(!voice.isSpeaking && !voice.pttPressed, 'PTT without live capture stays inactive even with a selected channel');
    await audio.startMicrophone();
    state(false, false, 'restarting never restores held gate');

    audio.handlePttState(true);
    const physical = audio.rawMicStream.getAudioTracks()[0];
    const output = audio.getLocalAudioStream().getAudioTracks()[0];
    physical.stop();
    physical.dispatchEvent(new Event('ended'));
    check(output.readyState === 'live', 'Web Audio output remains live after physical loss');
    state(false, false, 'ended input cannot be mistaken for live destination output');
    audio.stopMicrophone();

    const [{ bindMicrophoneRecovery }, { bindUserNotices }, { t: translate }] = await Promise.all([
      import('/core/AudioDeviceService.ts'), import('/core/userNotices.ts'), import('/i18n/index.ts'),
    ]);
    const unbindRecovery = bindMicrophoneRecovery();
    const capture = navigator.mediaDevices.getUserMedia;
    const enumerate = navigator.mediaDevices.enumerateDevices;
    const previousMicrophone = settings.selectedMicrophoneId;
    const joinFailures = [];
    const disconnections = [];
    const recoveries = [];
    const offFailed = appEvents.on('voice.microphone_failed', ({ error }) => { joinFailures.push(error); });
    const offDisconnected = appEvents.on('voice.microphone_disconnected', () => { disconnections.push(true); });
    const offRecovered = appEvents.on('voice.microphone_recovered', ({ outcome }) => { recoveries.push(outcome); });
    const until = async (condition, message) => {
      for (let attempt = 0; attempt < 300 && !condition(); attempt++) await delay(10);
      check(condition(), message);
    };
    const unplug = () => {
      const track = audio.rawMicStream.getAudioTracks()[0];
      track.stop();
      track.dispatchEvent(new Event('ended'));
    };
    const connectedInputs = new Set();
    navigator.mediaDevices.enumerateDevices = async () => [...connectedInputs]
      .map((deviceId) => ({ kind: 'audioinput', deviceId, label: deviceId, groupId: '' }));
    const requested = [];
    const captureConnected = async (constraints) => {
      const deviceId = constraints.audio.deviceId?.exact ?? '';
      requested.push(deviceId);
      if (!connectedInputs.size || (deviceId && !connectedInputs.has(deviceId))) {
        throw new DOMException('Requested device not found', 'NotFoundError');
      }
      return capture();
    };
    try {
      settings.inputMode = 'voice_activity';
      appEvents.emit('settings.updated');
      settings.selectedMicrophoneId = 'usb-headset';
      await audio.startMicrophone();
      state(true, false, 'the chosen microphone is live in the call');
      connectedInputs.add('laptop-microphone');
      navigator.mediaDevices.getUserMedia = captureConnected;
      unplug();
      state(false, false, 'an unplugged microphone closes at once');
      await until(() => recoveries.length === 1, 'an unplugged microphone is replaced mid-call');
      check(recoveries[0] === 'fallback' && requested.join() === 'usb-headset,' && !disconnections.length,
        'the chosen device is tried first, then the system default, and the fallback is announced');
      state(true, false, 'the recovered microphone is live again');
      check(settings.selectedMicrophoneId === 'usb-headset', 'the fallback never replaces the chosen device');

      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await delay(100);
      check(recoveries.length === 1 && requested.length === 2, 'a device change while the chosen microphone is still away keeps the default');
      connectedInputs.add('usb-headset');
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await until(() => recoveries.length === 2, 'plugging the chosen microphone back moves the call to it');
      check(recoveries[1] === 'returned' && requested.at(-1) === 'usb-headset', 'the call returns to the chosen microphone and says so');
      state(true, false, 'the returned microphone is live');

      const unbindNotices = bindUserNotices();
      try {
        connectedInputs.clear();
        unplug();
        await until(() => disconnections.length === 1, 'a microphone that cannot be replaced is reported');
        check(!joinFailures.length && recoveries.length === 2, 'losing the microphone mid-call is not reported as joining without one');
        await until(() => document.body.textContent.includes(translate('voiceJoin.microphoneLostTitle')),
          'the person sees that the microphone was disconnected');
        check(!document.body.textContent.includes(translate('voiceJoin.microphoneTitle')),
          'the notice does not claim the call was joined without a microphone');
        document.querySelector('.dialog-card [data-action="confirm"]')?.click();
        document.querySelector('.chat-copy-toast-close')?.click();
      } finally {
        unbindNotices();
      }
      connectedInputs.add('usb-headset');
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await until(() => recoveries.length === 3, 'connecting a microphone recovers the call');
      check(recoveries[2] === 'restored' && disconnections.length === 1, 'on the chosen device, announced as restored');
      state(true, false, 'the reconnected microphone is live again');

      // On the system default, the call follows the system when it moves its default, not every device connected.
      settings.selectedMicrophoneId = '';
      let systemDefault = 'Headset';
      const desktopInputs = new Set(['Headset']);
      navigator.mediaDevices.enumerateDevices = async () => [
        { kind: 'audioinput', deviceId: 'default', label: `Default - ${systemDefault}`, groupId: systemDefault },
        ...[...desktopInputs].map((label) => ({ kind: 'audioinput', deviceId: label, label, groupId: label })),
      ];
      await audio.startMicrophone();
      let opened = requested.length;
      const reopened = () => requested.length - opened;
      desktopInputs.add('Webcam');
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await delay(100);
      check(reopened() === 0, 'connecting a device that does not become the default keeps the call on its microphone');
      systemDefault = 'Webcam';
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await until(() => reopened() === 1, 'the call reopens the system default when the system moves it');
      check(requested.at(-1) === '' && settings.selectedMicrophoneId === '' && recoveries.length === 3,
        'the default is reopened without choosing a device or announcing a loss');
      state(true, false, 'the microphone on the new default is live');
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await delay(100);
      check(reopened() === 1, 'the same default is not reopened again');

      // Android names no device in its default: it picks one among those connected when the microphone opens.
      const androidInputs = new Set(['Speakerphone']);
      navigator.mediaDevices.enumerateDevices = async () => [
        { kind: 'audioinput', deviceId: 'default', label: 'Default', groupId: 'default' },
        ...[...androidInputs].map((label) => ({ kind: 'audioinput', deviceId: label, label, groupId: label })),
      ];
      audio.stopMicrophone();
      await audio.startMicrophone();
      opened = requested.length;
      androidInputs.add('Bluetooth headset');
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await until(() => reopened() === 1, 'a headset connected on Android moves the call to the default it now picks');
      state(true, false, 'the microphone reopened on Android is live');

      settings.selectedMicrophoneId = 'usb-headset';
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'usb-headset', label: 'usb-headset', groupId: '' }];
      audio.stopMicrophone();
      await audio.startMicrophone();
      opened = requested.length;
      connectedInputs.add('laptop-microphone');
      navigator.mediaDevices.enumerateDevices = async () => [...connectedInputs]
        .map((deviceId) => ({ kind: 'audioinput', deviceId, label: deviceId, groupId: '' }));
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
      await delay(100);
      check(reopened() === 0, 'a call on a chosen microphone ignores the system default');
    } finally {
      navigator.mediaDevices.getUserMedia = capture;
      navigator.mediaDevices.enumerateDevices = enumerate;
      settings.selectedMicrophoneId = previousMicrophone;
      offFailed();
      offDisconnected();
      offRecovered();
      unbindRecovery();
      audio.stopMicrophone();
    }

    const setupAudioGraph = audio.setupAudioGraph;
    let resumeSetup;
    let graphReady;
    const setupPaused = new Promise((resolve) => { graphReady = resolve; });
    const setupResume = new Promise((resolve) => { resumeSetup = resolve; });
    audio.setupAudioGraph = async (stream) => {
      await setupAudioGraph.call(audio, stream);
      graphReady();
      await setupResume;
    };
    try {
      const starting = audio.startMicrophone();
      const result = starting.then(() => null, (error) => error);
      await setupPaused;
      audio.handlePttState(true);
      check(!voice.isSpeaking && !voice.pttPressed && !voice.microphoneOpen,
        'PTT stays inactive while microphone graph initialization is pending');
      audio.stopMicrophone();
      resumeSetup();
      const error = await result;
      check(error?.name === 'AbortError', 'stop during awaited setup cancels without null dereference');
      check(audio.unbindMicrophoneEvents.length === 0, 'cancelled startup installs no track listeners');
      state(false, false, 'cancelled startup leaves microphone UI reset');
    } finally {
      resumeSetup();
      audio.setupAudioGraph = setupAudioGraph;
    }

    const { networkClient } = await import('/core/NetworkClient.ts');
    const originalSend = networkClient.send;
    const originalPlay = soundEffects.play;
    const previousSoundboardMuted = settings.soundboardMuted;
    const sent = [];
    networkClient.send = (type, payload) => { sent.push({ type, payload }); };
    soundEffects.play = () => {};
    try {
      voice.reset();
      voice.isMuted = voice.isDeafened = false;
      settings.inputMode = 'voice_activity';
      audio.setDeafened(false);
      audio.setMuted(false);
      controls.toggleMicrophoneMute();
      check(voice.isMuted && settings.isMuted, 'microphone mute is saved outside a call');
      check(sent.length === 0 && !audio.getLocalAudioStream(), 'pre-mute neither signals a server nor starts capture');
      voice.setChannel('destroy-fixture');
      await audio.startMicrophone();
      state(false, false, 'microphone starts closed when muted before joining');
      check(audio.rawMicStream.getAudioTracks().every(track => !track.enabled), 'pre-mute also disables the raw input before it can be published');
      voice.setChannel('premute-fixture');
      check(voice.isMuted, 'joining a channel preserves pre-mute');

      controls.toggleAudioDeafen();
      controls.toggleAudioDeafen();
      check(voice.isMuted && !voice.isDeafened, 'undeafen preserves a previously muted microphone');
      controls.toggleMicrophoneMute();
      state(true, false, 'in-call microphone unmute opens the media gate');
      check(sent.at(-1).type === 'VOICE_STATE_UPDATE' && sent.at(-1).payload.isMuted === false, 'in-call mute changes still notify the server');
      controls.toggleAudioDeafen();
      state(false, false, 'in-call deafen closes the microphone');
      controls.toggleMicrophoneMute();
      check(!voice.isMuted && !voice.isDeafened && sent.at(-1).payload.isDeafened === false, 'explicit microphone unmute also undeafens');
      state(true, false, 'unmute while deafened clears cached audio mute as well as UI flags');
      voice.setServerMuted(true);
      controls.toggleMicrophoneMute();
      controls.toggleMicrophoneMute();
      state(false, false, 'local unmute cannot bypass server mute');
      voice.setServerMuted(false);

      audio.stopMicrophone();
      voice.reset();
      const beforeLocalActions = sent.length;
      controls.toggleAudioDeafen();
      check(voice.isMuted && voice.isDeafened && settings.isDeafened, 'deafen outside a call saves both privacy flags');
      controls.toggleAudioDeafen();
      check(!voice.isMuted && !voice.isDeafened, 'undeafen outside a call restores the previously open microphone preference');
      controls.toggleMicrophoneMute();
      settings.soundboardMuted = false;
      let settingsEvents = 0;
      const offSettings = appEvents.on('settings.updated', () => { settingsEvents++; });
      controls.toggleSoundboardMute();
      offSettings();
      check(settings.soundboardMuted && settingsEvents === 1, 'soundboard mute outside a call emits one settings update');
      check(JSON.parse(localStorage.getItem('monky_settings')).soundboardMuted, 'soundboard pre-mute is persisted');
      controls.toggleSoundboardMute();
      check(!settings.soundboardMuted, 'soundboard can also be unmuted outside a call');
      voice.reset();
      check(voice.isMuted && new VoiceStore().isMuted, 'leaving and restoring saved settings preserve pre-mute');
      check(sent.length === beforeLocalActions && !audio.getLocalAudioStream(), 'all outside-call mute controls remain local and do not open capture');
    } finally {
      networkClient.send = originalSend;
      soundEffects.play = originalPlay;
      settings.soundboardMuted = previousSoundboardMuted;
      voice.reset();
      voice.setDeafened(false);
      voice.setMuted(false);
      audio.setDeafened(false);
      audio.setMuted(false);
      settings.inputMode = 'push_to_talk';
    }
    await audio.startMicrophone();
    audio.handlePttState(true);
    audio.destroy();
    state(false, false, 'destroy clears live gate and held key');

    const store = new VoiceStore();
    const foreground = [];
    const offRouting = appEvents.on('voice.microphone_updated', () => foreground.push(routing.isForegroundEvent()));
    routing.setForegroundContext(false);
    store.setMicrophoneState(true, true);
    check(foreground.length === 0, 'background routing defers global microphone event');
    routing.setForegroundContext(true);
    await Promise.resolve();
    check(foreground.length === 1 && foreground[0], 'deferred event reaches foreground UI');
    const speechEvents = [];
    const offSpeechRouting = appEvents.on('voice.speaking_changed', (speaking) => {
      speechEvents.push({ speaking, foreground: routing.isForegroundEvent() });
    });
    store.setSpeaking(true);
    check(!store.isSpeaking && speechEvents.length === 0, 'store rejects speech without a voice channel even with stale open-microphone state');
    store.currentVoiceChannelId = 'store-speaking-fixture';
    routing.setForegroundContext(false);
    store.setSpeaking(true);
    check(speechEvents.length === 0, 'global speaking notifications are deferred outside background routing');
    routing.setForegroundContext(true);
    await Promise.resolve();
    check(speechEvents.length === 1 && speechEvents[0].speaking && speechEvents[0].foreground,
      'speaking notifications reach only the restored foreground context');
    store.setServerMuted(true);
    check(!store.isSpeaking && speechEvents.at(-1).speaking === false, 'administrative mute clears speaking immediately');
    store.setSpeaking(true);
    check(!store.isSpeaking, 'late speech cannot override administrative mute');
    offSpeechRouting();
    store.reset();
    check(!store.microphoneOpen && !store.pttPressed, 'store reset clears ephemeral state');
    offRouting();
    return checks;
  } finally {
    off();
    offSpeaking();
    routing.setForegroundContext(true);
    audio.destroy();
    source.stream.getTracks().forEach((track) => track.stop());
    await input.close();
  }
}
