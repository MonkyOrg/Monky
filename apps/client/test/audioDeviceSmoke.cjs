const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { runMediaSettingsPopoverSmoke } = require(path.join(__dirname, 'fixtures', 'mediaSettingsPopovers.cjs'));
const { runColorPickerSmoke, renderColorPickerPreview } = require(path.join(__dirname, 'fixtures', 'colorPicker.cjs'));

module.exports = { runAudioDeviceSmoke, runMediaSettingsPopoverSmoke, runColorPickerSmoke };

if (require.main === module || process.argv[1] === __filename) {
  const clientRoot = path.resolve(__dirname, '..');
  if (!process.versions.electron) {
    const profile = path.join(clientRoot, 'dist-test', `audio-device-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_AUDIO_DEVICE_TEST_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], { cwd: clientRoot, env, stdio: 'inherit' });
    const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    child.once('error', (error) => { console.error(error); cleanup(); process.exitCode = 1; });
    child.once('exit', (code) => { cleanup(); process.exitCode = code ?? 1; });
  } else {
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', process.env.MONKY_AUDIO_DEVICE_TEST_PROFILE);
    app.on('window-all-closed', () => {});
    require('./fixtures/ciGraphics.cjs')(app);
    let vite;
    let window;
    let timeout;
    const finish = async (code) => {
      clearTimeout(timeout);
      if (window?.webContents.debugger.isAttached()) window.webContents.debugger.detach();
      if (window && !window.isDestroyed()) window.destroy();
      if (vite) await vite.close();
      app.exit(code);
    };
    app.whenReady().then(async () => {
      const { createServer } = await import('vite');
      vite = await createServer({
        configFile: path.join(clientRoot, 'vite.config.ts'),
        logLevel: 'error',
        cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
        server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
        plugins: [{
          name: 'audio-device-fixture',
          configureServer(server) {
            server.middlewares.use((request, response, next) => {
              if (request.url !== '/__audio_devices__') return next();
              response.setHeader('Content-Type', 'text/html');
              response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/theme.css"></head><body></body></html>');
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
        show: false, width: 1050, height: 850,
        webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
          offscreen: !process.argv.includes('--screenshots') },
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.setAudioMuted(true);
      const origin = `http://127.0.0.1:${address.port}`;
      const external = [];
      window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
        const url = new URL(details.url);
        const allowed = url.origin === origin || url.protocol === 'blob:' || url.protocol === 'data:';
        // Vite's injected client probes local HMR even when the server disables it.
        const localHmr = url.protocol === 'ws:' && url.hostname === '127.0.0.1'
          && (url.port === String(address.port) || url.port === '0');
        if (!allowed && !localHmr) external.push(details.url);
        callback({ cancel: !allowed });
      });
      timeout = setTimeout(() => { console.error('Audio/media controls smoke timed out'); void finish(1); }, 150_000);
      await window.loadURL(`${origin}/__audio_devices__`);
      window.webContents.debugger.attach('1.3');
      await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      });
      if (!process.argv.includes('--color-picker-only')) {
        if (process.argv.includes('--web')) {
          await window.webContents.executeJavaScript(`import('/platform/web/webPlatform.ts').then(({ webCapabilities }) => {
            window.api = { capabilities: webCapabilities() };
          })`, true);
        }
        const checks = await window.webContents.executeJavaScript(`(${runAudioDeviceSmoke.toString()})()`, true);
        console.log(`Audio device smoke: ${checks} checks passed`);
        if (process.argv.includes('--audio-only')) {
          await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
          await window.webContents.executeJavaScript(`(${renderAudioDevicePreview.toString()})()`, true);
          try {
            for (const kind of ['input', 'output']) {
              const before = await window.webContents.executeJavaScript(`(() => {
                document.querySelector('[data-audio-device="${kind}"]').click();
                const slider = document.querySelector('.audio-device-popover:not([data-ui-closing]) [data-volume-direction="${kind}"]');
                slider.focus(); return Number(slider.value);
              })()`, true);
              for (const type of ['keyDown', 'keyUp']) await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
                type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39,
              });
              await window.webContents.executeJavaScript(`import('/stores/settingsStore.ts').then(({ settingsStore }) => {
                const slider = document.querySelector('.audio-device-popover:not([data-ui-closing]) [data-volume-direction="${kind}"]');
                if (Number(slider.value) !== ${Math.min(200, before + 1)}
                    || settingsStore.${kind}Volume !== Number(slider.value) || document.activeElement !== slider) {
                  throw new Error('Native keyboard did not apply the ${kind} quick volume while preserving focus');
                }
              })`, true);
            }
            console.log(`Quick volumes: native keyboard applies input/output gain (${process.argv.includes('--web') ? 'web' : 'desktop'})`);
          } finally {
            await window.webContents.executeJavaScript('window.cleanupAudioDevicePreview()', true);
          }
        }
        if (!process.argv.includes('--audio-only')) {
          const mediaChecks = await window.webContents.executeJavaScript(`(${runMediaSettingsPopoverSmoke.toString()})()`, true);
          console.log(`Quick camera/noise controls: ${mediaChecks} checks passed`);
        }
      }
      if (!process.argv.includes('--audio-only')) {
        const colorChecks = await window.webContents.executeJavaScript(`(${runColorPickerSmoke.toString()})()`, true);
        console.log(`Shared color picker: ${colorChecks} checks passed`);
      }
      if (process.argv.includes('--color-picker-only') || process.argv.includes('--color-native')) {
        await window.webContents.executeJavaScript(`(${renderColorPickerPreview.toString()})()`, true);
        try {
          await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
          await new Promise(resolve => setTimeout(resolve, 220));
          const rect = await window.webContents.executeJavaScript(`(() => {
            const rect = document.querySelector('[data-color-area]').getBoundingClientRect();
            return { x: rect.left + rect.width * 0.75, y: rect.top + rect.height * 0.25 };
          })()`);
          for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
            await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
              type, ...rect, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1,
            });
          }
          await window.webContents.executeJavaScript(`if (window.colorFixtureSelections.at(-1) !== '#bf3030') throw new Error('Native pointer selection did not preserve the exact SV color'); document.querySelector('[data-color-hue]').focus()`, true);
          for (const type of ['keyDown', 'keyUp']) {
            await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
          }
          await window.webContents.executeJavaScript(`if (document.querySelector('[data-color-hue]').value !== '1' || window.colorFixtureSelections.at(-1) === '#bf3030') throw new Error('Native keyboard hue selection did not apply')`);
          console.log('Shared color picker: native pointer and keyboard interactions passed');
          const artifact = process.argv.find(arg => arg.startsWith('--color-artifact='))?.slice('--color-artifact='.length)
            ?? process.env.MONKY_COLOR_PICKER_ARTIFACT;
          if (artifact) {
            await new Promise(resolve => setTimeout(resolve, 120));
            fs.writeFileSync(artifact, (await window.webContents.capturePage()).toPNG());
            console.log(`Isolated color picker image: ${artifact}`);
          }
        } finally {
          window.webContents.debugger.detach();
          await window.webContents.executeJavaScript('window.cleanupColorPickerPreview()');
        }
      }
      if (external.length) throw new Error(`Unexpected external requests: ${external.join(', ')}`);
      if (process.argv.includes('--screenshots')) {
        window.setContentSize(760, 360);
        window.showInactive();
        await window.webContents.executeJavaScript(`(${renderAudioDevicePreview.toString()})()`, true);
        for (const kind of ['input', 'output']) {
          await window.webContents.executeJavaScript(`document.querySelector('[data-audio-device="${kind}"]').click()`, true);
          await new Promise((resolve) => setTimeout(resolve, 250));
          const image = await window.webContents.capturePage();
          const filename = path.join(clientRoot, 'dist-test', `audio-device-${kind}.png`);
          fs.writeFileSync(filename, image.toPNG());
          console.log(`Screenshot: ${filename}`);
          if (kind === 'input') {
            await window.webContents.executeJavaScript(`document.querySelector('.audio-device-current').dispatchEvent(new MouseEvent('mouseenter')); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
            await window.webContents.executeJavaScript(`if (document.querySelector('.audio-device-options').getBoundingClientRect().left < document.querySelector('.audio-device-current').getBoundingClientRect().right) throw new Error('Device submenu must open beside the selected-device row when space is available')`);
            fs.writeFileSync(path.join(clientRoot, 'dist-test', 'audio-device-input-options.png'), (await window.webContents.capturePage()).toPNG());
          }
        }
        await window.webContents.executeJavaScript('window.cleanupAudioDevicePreview()', true);
      }
      if (process.argv.includes('--screenshots')) {
        window.setContentSize(1000, 720);
        await window.webContents.executeJavaScript(`import('/views/SettingsModal.ts').then(({ settingsModal }) => settingsModal.open('voice_video'))`, true);
        for (const section of ['speech-detection', 'noise-suppression']) {
          await window.webContents.executeJavaScript(`document.querySelector('[data-section-target="${section}"]').click()`, true);
          await new Promise(resolve => setTimeout(resolve, 300));
          const file = path.join(clientRoot, 'dist-test', `voice-settings-${section}.png`);
          fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG());
          console.log(`Screenshot: ${file}`);
        }
        await window.webContents.executeJavaScript(`import('/views/SettingsModal.ts').then(({ settingsModal }) => settingsModal.close())`, true);
      }
      await finish(0);
    }).catch(async (error) => { console.error(error); await finish(1); });
  }
}

async function renderAudioDevicePreview() {
  const [{ bindAudioDevicePopovers }] = await Promise.all([
    import('/views/AudioDevicePopover.ts'), import('/styles/fonts.css'),
  ]);
  const original = { gum: navigator.mediaDevices.getUserMedia, enumerate: navigator.mediaDevices.enumerateDevices };
  const context = new AudioContext();
  const destination = context.createMediaStreamDestination();
  navigator.mediaDevices.getUserMedia = async () => destination.stream.clone();
  navigator.mediaDevices.enumerateDevices = async () => [
    { kind: 'audioinput', deviceId: 'default', label: 'Default' },
    { kind: 'audioinput', deviceId: 'usb-microphone', label: 'Microfone USB' },
    { kind: 'audiooutput', deviceId: 'default', label: 'Default' },
    { kind: 'audiooutput', deviceId: 'headphones', label: 'Fones de ouvido USB' },
  ];
  const root = document.createElement('div');
  root.style.cssText = 'position:fixed;left:12px;bottom:12px;padding:12px;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:var(--radius-md)';
  root.innerHTML = `<div class="user-quick-actions">
    <div class="audio-control-group">
      <button class="btn-icon" aria-label="Microfone"><span class="material-symbols-outlined md-20">mic</span></button>
      <button class="audio-device-trigger" data-audio-device="input"><span class="material-symbols-outlined">keyboard_arrow_up</span></button>
    </div>
    <div class="audio-control-group">
      <button class="btn-icon" aria-label="Fones"><span class="material-symbols-outlined md-20">headphones</span></button>
      <button class="audio-device-trigger" data-audio-device="output"><span class="material-symbols-outlined">keyboard_arrow_up</span></button>
    </div>
    <button class="btn-icon" aria-label="Configurações"><span class="material-symbols-outlined md-20">settings</span></button>
  </div>`;
  document.body.append(root);
  const off = bindAudioDevicePopovers(root);
  window.cleanupAudioDevicePreview = async () => {
    off();
    root.remove();
    destination.stream.getTracks().forEach((track) => track.stop());
    await context.close();
    navigator.mediaDevices.getUserMedia = original.gum;
    navigator.mediaDevices.enumerateDevices = original.enumerate;
    delete window.cleanupAudioDevicePreview;
  };
  await document.fonts.ready;
}

async function runAudioDeviceSmoke() {
  const [{ bindAudioDevicePopovers }, { bindMicrophoneLevelMeter }, devices, { settingsStore: settings },
    { voiceStore: voice }, { audioProcessor: audio }, { appEvents }, { settingsModal }, { VoiceVideoTab }] = await Promise.all([
    import('/views/AudioDevicePopover.ts'), import('/core/MicrophoneLevelMeter.ts'),
    import('/core/AudioDeviceService.ts'), import('/stores/settingsStore.ts'),
    import('/stores/voiceStore.ts'),     import('/core/AudioProcessor.ts'), import('/core/EventBus.ts'), import('/views/SettingsModal.ts'),
    import('/views/settings/tabs/VoiceVideoTab.ts'),
  ]);
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const wait = () => new Promise((resolve) => setTimeout(resolve, 80));
  const savedMicrophone = settings.selectedMicrophoneId;
  settings.selectedMicrophoneId = '';
  const reasons = [
    devices.microphoneFailureReason(new DOMException('Requested device not found', 'NotFoundError')),
    devices.microphoneFailureReason(new DOMException('Could not start audio source', 'NotReadableError')),
    devices.microphoneFailureReason(new DOMException('Permission denied', 'NotAllowedError')),
    devices.microphoneFailureReason(new Error('Some Chromium detail')),
  ];
  settings.selectedMicrophoneId = 'mic-gone';
  reasons.push(devices.microphoneFailureReason(new DOMException('Requested device not found', 'NotFoundError')));
  settings.selectedMicrophoneId = savedMicrophone;
  check(reasons.every(reason => reason && !/Requested device|Could not start|Permission denied|Chromium/.test(reason)),
    'A failed microphone is explained in the app language, never with the browser message');
  check(new Set(reasons.slice(0, 3)).size === 3 && reasons[4] !== reasons[0],
    'No microphone, a busy one, a denied permission and a missing selected device each get their own explanation');
  const original = {
    gum: navigator.mediaDevices.getUserMedia, enumerate: navigator.mediaDevices.enumerateDevices,
    AudioContext: window.AudioContext, raw: audio.getRawMicrophoneStream,
    sink: HTMLMediaElement.prototype.setSinkId, mic: settings.selectedMicrophoneId,
    speaker: settings.selectedSpeakerId, noiseMode: settings.noiseSuppressionMode, inputMode: settings.inputMode,
    inputVolume: settings.inputVolume, outputVolume: settings.outputVolume,
    channel: voice.currentVoiceChannelId,
    muted: voice.isMuted, serverMuted: voice.serverMuted,
    raf: window.requestAnimationFrame, cancelRaf: window.cancelAnimationFrame,
    storage: localStorage.getItem('monky_settings'),
  };
  const input = new original.AudioContext();
  const destination = input.createMediaStreamDestination();
  const oscillator = input.createOscillator();
  oscillator.frequency.value = 900;
  oscillator.connect(destination);
  oscillator.start();
  await input.resume();
  const captures = [];
  const contexts = [];
  const sinks = [];
  const frames = new Set();
  // Hidden Electron windows do not consistently receive compositor frames.
  window.requestAnimationFrame = (callback) => {
    const id = window.setTimeout(() => { frames.delete(id); callback(performance.now()); }, 16);
    frames.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => { window.clearTimeout(id); frames.delete(id); };
  let captureError = null;
  let pending = null;
  let callStream = null;
  let list = [
    { kind: 'audioinput', deviceId: 'default', label: 'Default' },
    { kind: 'audioinput', deviceId: 'mic-1', label: '<b>Microphone</b>' },
    { kind: 'audioinput', deviceId: 'mic-2', label: 'Microphone 2' },
    { kind: 'audiooutput', deviceId: 'speaker-1', label: 'Speaker' },
  ];
  navigator.mediaDevices.enumerateDevices = async () => list;
  navigator.mediaDevices.getUserMedia = async () => {
    if (captureError) throw captureError;
    if (pending) return await new Promise((resolve) => { pending.resolve = resolve; });
    const stream = destination.stream.clone();
    captures.push(stream);
    return stream;
  };
  class PreviewAudioContext extends original.AudioContext {
    constructor(...args) { super(...args); contexts.push(this); }
    createMediaStreamSource(stream) {
      this.previewStream = stream;
      return super.createMediaStreamSource(stream);
    }
    createAnalyser() {
      const analyser = super.createAnalyser();
      // Deterministic sample data, while retaining real streams/nodes/contexts:
      // CI may have no functioning audio output clock for the synthetic source.
      analyser.getByteFrequencyData = (buffer) => {
        const audible = this.previewStream?.getAudioTracks().some((track) => track.readyState === 'live' && track.enabled);
        buffer.fill(audible ? 96 : 0);
      };
      return analyser;
    }
  }
  window.AudioContext = PreviewAudioContext;
  HTMLMediaElement.prototype.setSinkId = async function (id) {
    if (id === 'broken') throw new DOMException('Gone', 'NotFoundError');
    sinks.push(id);
  };
  audio.getRawMicrophoneStream = () => callStream;
  settings.selectedMicrophoneId = '';
  settings.selectedSpeakerId = '';
  settings.noiseSuppressionMode = 'off';
  settings.inputMode = 'voice_activity';
  settings.inputVolume = 125;
  settings.outputVolume = 80;
  voice.currentVoiceChannelId = null;
  voice.isMuted = false;
  voice.serverMuted = false;
  let speakingEvents = 0;
  const offSpeaking = appEvents.on('local.speaking', (speaking) => { if (speaking) speakingEvents++; });
  const root = document.createElement('div');
  root.className = 'user-quick-actions';
  root.style.cssText = 'position:fixed;left:12px;bottom:12px';
  root.innerHTML = '<button class="btn-icon" data-audio-device="input">up</button><button class="btn-icon" data-audio-device="output">up</button><button id="outside-audio">outside</button>';
  document.body.append(root);
  const inputTrigger = root.querySelector('[data-audio-device="input"]');
  const outputTrigger = root.querySelector('[data-audio-device="output"]');
  const off = bindAudioDevicePopovers(root);
  const settingsTab = new VoiceVideoTab();
  const settingsHost = document.createElement('div');
  settingsHost.innerHTML = settingsTab.renderHtml();
  settingsHost.hidden = true;
  settingsTab.attachEvents(settingsHost);
  const panel = () => document.querySelector('.audio-device-popover:not([data-ui-closing])');
  let offExtra = () => {};
  let offApply = devices.registerAudioDeviceApplier(async () => {});
  try {
    inputTrigger.click();
    await wait();
    check(inputTrigger.getAttribute('aria-expanded') === 'true', 'input trigger expanded');
    check(getComputedStyle(inputTrigger).width === '18px', 'footer specificity preserves compact independent arrow');
    check(panel()?.querySelector('select')?.hidden && panel().querySelectorAll('.vad-meter').length === 1,
      'input panel replaces the native picker with a device row and shared meter');
    const inputModes = [...panel().querySelectorAll('[data-input-mode]')];
    const inputVolume = panel().querySelector('[data-volume-direction=input]');
    check(panel().querySelectorAll('button').length === 4 && inputModes.length === 2
      && panel().querySelectorAll('input').length === 1 && inputVolume?.value === '125',
      'input popup adds only the persisted input gain beside existing device and mode controls');
    check(inputVolume.min === '0' && inputVolume.max === '200' && inputVolume.step === '1'
      && inputVolume.labels[0]?.textContent.toLowerCase().includes('volume')
      && document.getElementById(inputVolume.getAttribute('aria-describedby'))?.textContent,
      'quick volume exposes a labeled native keyboard slider with the shared bounds and hint');
    const setVolume = (slider, value) => {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    };
    setVolume(inputVolume, 175);
    check(settings.inputVolume === 175 && settings.outputVolume === 80
      && JSON.parse(localStorage.getItem('monky_settings')).inputVolume === 175
      && settingsHost.querySelector('[data-volume-direction=input]').value === '175'
      && inputVolume.getAttribute('aria-valuetext') === '175%'
      && inputVolume.style.getPropertyValue('--slider-progress') === '87.5%',
      'quick input gain applies/persists immediately and synchronizes the settings slider and accessible percentage');
    setVolume(settingsHost.querySelector('[data-volume-direction=input]'), 90);
    check(inputVolume.value === '90' && panel().querySelector('[data-volume-value]').textContent === '90%',
      'settings changes synchronize the already-open quick gain without remounting it');
    settings.inputVolume = 130;
    appEvents.emit('settings.updated', { keys: ['inputVolume'] });
    check(inputVolume.value === '130', 'a preference from another window synchronizes the quick gain');
    setVolume(inputVolume, -10);
    check(settings.inputVolume === 0, 'quick microphone gain can reach silence and cannot go below zero');
    const savedGain = settings.inputVolume;
    check(inputModes[0].getAttribute('aria-pressed') === 'true'
      && inputModes[0].querySelector('.audio-input-mode-check').textContent === 'check',
    'quick input mode reflects the persisted VAD selection');
    if (window.api?.capabilities?.globalShortcuts === false) {
      check(inputModes[1].getAttribute('aria-disabled') === 'true' && settings.inputMode === 'voice_activity',
        'web quick input gain remains available while desktop-only PTT stays locked');
    } else {
      inputModes[1].click();
      await wait();
      check(settings.inputMode === 'push_to_talk' && inputModes[1].getAttribute('aria-pressed') === 'true'
        && JSON.parse(localStorage.getItem('monky_settings')).inputMode === 'push_to_talk',
      'quick input mode switches to PTT through the shared persisted setting');
      inputModes[0].click();
      await wait();
      check(settings.inputMode === 'voice_activity' && inputModes[0].getAttribute('aria-pressed') === 'true',
        'quick input mode switches back to voice activity');
    }
    check(panel().querySelector('option[value="mic-1"]').textContent === '<b>Microphone</b>' && !panel().querySelector('b'),
      'device labels are escaped by DOM options');
    check(panel().getBoundingClientRect().bottom <= inputTrigger.getBoundingClientRect().top, 'panel opens above anchor');
    const row = panel().querySelector('.audio-device-current');
    check(document.activeElement === row, 'focus moves into current device row');
    check(getComputedStyle(panel().querySelector('.vad-meter-fill')).maskImage.includes('data:image/svg+xml'),
      'input level uses the segmented meter design');
    row.dispatchEvent(new MouseEvent('mouseenter'));
    const submenu = document.querySelector('.audio-device-options');
    check(!submenu.hidden && row.getAttribute('aria-expanded') === 'true', 'hovering device row opens its submenu');
    check(submenu.querySelector('[data-device-id="mic-1"]').textContent.includes('<b>Microphone</b>') && !submenu.querySelector('b'),
      'submenu renders device names as text rather than HTML');
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    check(submenu.contains(document.activeElement), 'ArrowRight moves focus into device choices');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    check(document.activeElement.dataset.deviceId === 'mic-2', 'End selects the last available device for keyboard navigation');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    check((submenu.hidden || submenu.hasAttribute('data-ui-closing')) && !!panel() && document.activeElement === row, 'First Escape closes only the submenu and restores row focus');
    const extra = document.createElement('div');
    extra.className = 'vad-meter';
    extra.innerHTML = '<div class="vad-meter-fill"></div>';
    root.append(extra);
    offExtra = bindMicrophoneLevelMeter(extra);
    for (let attempt = 0; attempt < 50 && Number(extra.getAttribute('aria-valuenow')) === 0; attempt++) await wait();
    check(captures.length === 1 && contexts.length === 1, 'settings and popover reuse one local preview graph');
    check(Number(extra.getAttribute('aria-valuenow')) > 0, 'Shared meter exposes the measured input level accessibly');
    check(!voice.isSpeaking && speakingEvents === 0,
      'Quick microphone settings measure local input without activating call-speaking indicators');
    offExtra();
    check(extra.getAttribute('aria-valuenow') === '0', 'Stopping a meter clears its accessible level as well as its bar');
    extra.remove();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait();
    check(!panel() && inputTrigger.getAttribute('aria-expanded') === 'false', 'Escape closes panel');
    check(document.activeElement === inputTrigger, 'Escape restores trigger focus');
    inputVolume.value = '55';
    inputVolume.dispatchEvent(new Event('input', { bubbles: true }));
    check(settings.inputVolume === savedGain, 'closed popup gain listeners are removed immediately');
    check(captures.every((stream) => stream.getTracks().every((track) => track.readyState === 'ended')), 'preview tracks stopped');
    check(contexts.every((context) => context.state === 'closed'), 'preview contexts closed');

    const captureCount = captures.length;
    outputTrigger.click();
    await wait();
    check(!panel().querySelector('.vad-meter') && captures.length === captureCount, 'output selector never captures microphone');
    const outputVolume = panel().querySelector('[data-volume-direction=output]');
    check(outputVolume?.value === '80' && !panel().querySelector('[data-volume-direction=input]'),
      'headphone popup offers only the persisted general output gain');
    setVolume(outputVolume, 240);
    check(settings.outputVolume === 200 && settings.inputVolume === 0
      && JSON.parse(localStorage.getItem('monky_settings')).outputVolume === 200
      && settingsHost.querySelector('[data-volume-direction=output]').value === '200',
      'quick output gain uses the shared 200% ceiling and does not alter microphone gain');
    settings.setOutputVolume(45);
    check(outputVolume.value === '45' && outputVolume.getAttribute('aria-valuetext') === '45%',
      'live master gain events synchronize the headphone slider');
    const saveVolume = settings.save;
    settings.save = () => { throw new Error('Expected volume persistence failure'); };
    try {
      outputVolume.dispatchEvent(new Event('change', { bubbles: true }));
      const error = document.querySelector('.chat-copy-toast[role=alert]:not([data-ui-closing])');
      check(error?.textContent.includes('volume') && settings.outputVolume === 45,
        'volume persistence failure uses the shared alert toast and keeps the live adjustment');
      error.querySelector('.chat-copy-toast-close').click();
    } finally { settings.save = saveVolume; }
    const output = panel().querySelector('select');
    panel().querySelector('.audio-device-current').click();
    document.querySelector('.audio-device-options:not([data-ui-closing]) [data-device-id="speaker-1"]').click();
    await wait();
    check(settings.selectedSpeakerId === 'speaker-1' && sinks.includes('speaker-1'), 'output persisted and validated');
    check(panel().querySelector('.audio-device-current-value').textContent === 'Speaker', 'current row shows the applied device');
    output.value = '';
    output.dispatchEvent(new Event('change'));
    await wait();
    check(settings.selectedSpeakerId === '' && sinks.includes(''), 'system default output can be restored');
    output.add(new Option('Broken output', 'broken'));
    output.value = 'broken';
    output.dispatchEvent(new Event('change'));
    await wait();
    check(settings.selectedSpeakerId === '' && output.value === '', 'failed output selection preserves system default');
    root.querySelector('#outside-audio').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    check(!panel(), 'outside pointer closes');
    const openSettings = settingsModal.open;
    let settingsTab = null;
    settingsModal.open = async tab => { settingsTab = tab; };
    try {
      outputTrigger.click();
      await wait();
      panel().querySelector('.audio-device-settings').click();
      check(settingsTab === 'voice_video' && !panel() && !document.querySelector('.audio-device-options:not([data-ui-closing]):not([hidden])'),
        'settings shortcut opens the voice tab after disposing both popup layers');
    } finally {
      settingsModal.open = openSettings;
    }

    pending = {};
    inputTrigger.click();
    await wait();
    check(typeof pending.resolve === 'function', 'permission capture is pending');
    inputTrigger.click();
    const late = destination.stream.clone();
    pending.resolve(late);
    pending = null;
    await wait();
    check(late.getTracks().every((track) => track.readyState === 'ended') && !panel(), 'late permission after close cannot leak capture');

    inputTrigger.click();
    await wait();
    const initialPreview = captures.at(-1);
    const outsideMic = panel().querySelector('select');
    outsideMic.value = 'mic-1';
    outsideMic.dispatchEvent(new Event('change'));
    await wait();
    check(settings.selectedMicrophoneId === 'mic-1' && JSON.parse(localStorage.getItem('monky_settings')).selectedMicrophoneId === 'mic-1',
      'outside-call input selection persists');
    check(initialPreview.getTracks().every((track) => track.readyState === 'ended'), 'device change releases previous preview');
    pending = {};
    outsideMic.value = 'mic-2';
    outsideMic.dispatchEvent(new Event('change'));
    await wait();
    inputTrigger.click();
    const cancelledProbe = destination.stream.clone();
    pending.resolve(cancelledProbe);
    pending = null;
    await wait();
    check(settings.selectedMicrophoneId === 'mic-1' && cancelledProbe.getTracks().every((track) => track.readyState === 'ended'),
      'closing during device permission cancels persistence and releases probe');

    window.AudioContext = class { constructor() { throw new Error('Audio graph failure'); } };
    inputTrigger.click();
    await wait();
    check(captures.at(-1).getTracks().every((track) => track.readyState === 'ended'), 'audio graph failure releases acquired tracks');
    check(Boolean(panel().querySelector('[role="status"]').textContent), 'audio graph failure shown');
    inputTrigger.click();
    window.AudioContext = PreviewAudioContext;
    inputTrigger.click();
    await wait();
    const endedPreview = captures.at(-1);
    endedPreview.getAudioTracks()[0].dispatchEvent(new Event('ended'));
    await wait();
    check(endedPreview.getTracks().every((track) => track.readyState === 'ended')
      && Boolean(panel().querySelector('[role="status"]').textContent), 'device-ended stops preview and reports unavailability');
    inputTrigger.click();

    captureError = new DOMException('Denied', 'NotAllowedError');
    inputTrigger.click();
    await wait();
    check(Boolean(panel().querySelector('[role="status"]').textContent), 'permission denial is visible');
    inputTrigger.click();
    captureError = null;
    callStream = destination.stream.clone();
    voice.currentVoiceChannelId = 'call';
    const beforeCall = captures.length;
    inputTrigger.click();
    await wait();
    check(captures.length === beforeCall, 'in-call preview reuses raw stream without capture');
    const callPreview = contexts.at(-1);
    const previewTrack = () => callPreview.previewStream?.getAudioTracks()[0];
    const callTrack = callStream.getAudioTracks()[0];
    check(previewTrack() && previewTrack() !== callTrack && previewTrack().readyState === 'live',
      'in-call preview measures its own clone of the call microphone');
    for (const mute of ['isMuted', 'serverMuted']) {
      voice[mute] = true;
      callStream.getAudioTracks().forEach((track) => { track.enabled = false; });
      appEvents.emit('voice.microphone_updated');
      await wait();
      check(callStream.getAudioTracks().every((track) => !track.enabled) && voice[mute],
        `${mute}: preview never unmutes live raw tracks or mute state`);
      check(captures.length === beforeCall && contexts.at(-1) === callPreview && callPreview.state === 'running'
        && previewTrack().enabled && previewTrack().readyState === 'live',
        `${mute}: muting neither reopens the microphone nor restarts the preview`);
      check(parseFloat(panel().querySelector('.vad-meter-fill').style.width) > 0,
        `${mute}: muted call still has a useful local input level (width=${panel().querySelector('.vad-meter-fill').style.width}, source=${input.state}, meter=${contexts.at(-1).state})`);
      voice[mute] = false;
      callStream.getAudioTracks().forEach((track) => { track.enabled = true; });
      appEvents.emit('voice.microphone_updated');
      await wait();
      check(contexts.at(-1) === callPreview && previewTrack().readyState === 'live' && callTrack.enabled,
        `${mute}: unmuting keeps the same preview`);
    }
    const applyCalls = [];
    let pendingSwitch = null;
    offApply();
    offApply = devices.registerAudioDeviceApplier(async (kind, id, signal) => {
      applyCalls.push([kind, id]);
      if (pendingSwitch) {
        pendingSwitch.signal = signal;
        await new Promise((resolve) => { pendingSwitch.resolve = resolve; });
        return;
      }
      if (id === 'mic-2') throw new Error('Replacement failed');
    });
    let mic = panel().querySelector('select');
    mic.value = 'mic-1';
    mic.dispatchEvent(new Event('change'));
    await wait();
    check(settings.selectedMicrophoneId === 'mic-1' && applyCalls[0]?.join(':') === 'input:mic-1', 'selection awaits existing live switch then persists');
    mic.value = 'mic-2';
    mic.dispatchEvent(new Event('change'));
    await wait();
    check(settings.selectedMicrophoneId === 'mic-1' && mic.value === 'mic-1', 'failed replacement retains previous selection');
    const switchError = document.querySelector('.chat-copy-toast[role="alert"]:not([data-ui-closing]) .chat-copy-toast-label');
    check(Boolean(switchError?.textContent) && !panel().querySelector('[role="status"]').textContent,
      'failed switch shown in the alert toast, not in the popover layout');
    switchError?.closest('.chat-copy-toast').querySelector('.chat-copy-toast-close').click();
    pendingSwitch = {};
    mic.value = 'mic-2';
    mic.dispatchEvent(new Event('change'));
    await wait();
    inputTrigger.click();
    check(pendingSwitch.signal?.aborted, 'closing forwards cancellation to the in-call switch adapter');
    pendingSwitch.resolve();
    pendingSwitch = null;
    await wait();
    check(settings.selectedMicrophoneId === 'mic-1', 'aborted in-call switch never persists late success');
    inputTrigger.click();
    await wait();
    mic = panel().querySelector('select');
    const previousCall = callStream;
    const beforeReplacement = captures.length;
    callStream = destination.stream.clone();
    appEvents.emit('voice.microphone_updated');
    await wait();
    check(captures.length === beforeReplacement && contexts.at(-1).state === 'running', 'live stream replacement retargets meter without new capture');
    previousCall.getTracks().forEach((track) => track.stop());
    list = [];
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    await wait();
    check(mic.querySelector('option[value="mic-1"]')?.disabled && mic.value === 'mic-1', 'hotplug preserves missing device explicitly');
    inputTrigger.click();
    check(callStream.getAudioTracks().every((track) => track.readyState === 'live' && track.enabled),
      'closing borrowed preview leaves call tracks alive and unchanged');
    voice.serverMuted = true;
    callStream.getAudioTracks().forEach((track) => { track.enabled = false; });
    inputTrigger.click();
    await wait();
    const mutedPreview = contexts.at(-1).previewStream;
    check(mutedPreview.getAudioTracks().every((track) => track.readyState === 'live' && track.enabled)
      && !callStream.getAudioTracks().some((track) => mutedPreview.getAudioTracks().includes(track)),
    'a muted-call panel previews its own enabled clone');
    inputTrigger.click();
    check(mutedPreview.getAudioTracks().every((track) => track.readyState === 'ended'),
      'closing a muted-call panel stops its preview clone');
    check(voice.serverMuted && callStream.getAudioTracks().every((track) => track.readyState === 'live' && !track.enabled),
      'closing the preview preserves admin mute and call tracks');
    voice.serverMuted = false;
    callStream.getTracks().forEach((track) => track.stop());
    callStream = null;
    voice.currentVoiceChannelId = null;
    inputTrigger.click();
    await wait();
    appEvents.emit('network.disconnected');
    await wait();
    check(!panel(), 'disconnect closes panel and capture');
    inputTrigger.click();
    await wait();
    root.remove();
    await wait();
    check(!panel(), 'detached anchor removes panel');
    check(captures.every((stream) => stream.getTracks().every((track) => track.readyState === 'ended')), 'all owned capture tracks cleaned up');
    check(contexts.every((context) => context.state === 'closed'), 'all preview contexts cleaned up');
    check(frames.size === 0, 'all preview animation callbacks cancelled');
  } finally {
    off();
    settingsTab.cleanup();
    offSpeaking();
    offExtra();
    offApply();
    root.remove();
    captures.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
    callStream?.getTracks().forEach((track) => track.stop());
    contexts.forEach((context) => { if (context.state !== 'closed') void context.close(); });
    frames.forEach((id) => window.clearTimeout(id));
    window.requestAnimationFrame = original.raf;
    window.cancelAnimationFrame = original.cancelRaf;
    oscillator.stop();
    oscillator.disconnect();
    destination.stream.getTracks().forEach((track) => track.stop());
    await input.close();
    window.AudioContext = original.AudioContext;
    navigator.mediaDevices.getUserMedia = original.gum;
    navigator.mediaDevices.enumerateDevices = original.enumerate;
    HTMLMediaElement.prototype.setSinkId = original.sink;
    audio.getRawMicrophoneStream = original.raw;
    settings.selectedMicrophoneId = original.mic;
    settings.selectedSpeakerId = original.speaker;
    settings.noiseSuppressionMode = original.noiseMode;
    settings.inputMode = original.inputMode;
    settings.inputVolume = original.inputVolume;
    settings.outputVolume = original.outputVolume;
    voice.currentVoiceChannelId = original.channel;
    voice.isMuted = original.muted;
    voice.serverMuted = original.serverMuted;
    if (original.storage === null) localStorage.removeItem('monky_settings');
    else localStorage.setItem('monky_settings', original.storage);
  }
  return checks;
}
