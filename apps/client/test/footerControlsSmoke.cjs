const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `footer-controls-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_FOOTER_TEST_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', (error) => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', (code) => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_FOOTER_TEST_PROFILE);
  app.on('window-all-closed', () => {});
  let vite, window, timeout;
  let phase = 'startup';
  const finish = async (code) => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    await vite?.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    timeout = setTimeout(() => { console.error(`Footer controls smoke timed out: ${phase}`); void finish(1); }, 60_000);
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'),
      logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{ name: 'footer-controls-fixture', configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url !== '/__footer_controls__') return next();
          res.setHeader('Content-Type', 'text/html');
          res.end(`<!doctype html><html><head>
            <link rel="stylesheet" href="/styles/fonts.css">
            <link rel="stylesheet" href="/styles/theme.css">
            <link rel="stylesheet" href="/styles/footerControls.css">
            </head><body><div id="app"></div></body></html>`);
        });
      } }],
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
      show: false, width: 1100, height: 760, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    window.webContents.on('console-message', (_event, level, message) => {
      if (level >= 3) console.error(`[renderer:${phase}] ${message}`);
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.debugger.attach('1.3');
    const motion = (value) => window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value }],
    });
    const verifyReducedMotion = async (fixture) => {
      let settled = false;
      let failure;
      const verification = window.webContents.executeJavaScript(`window.${fixture}.reduced()`, true).then(
        () => { settled = true; },
        (error) => { settled = true; failure = error; },
      );
      await window.webContents.executeJavaScript('void 0');
      // Delay the stimulus, not the assertion: paused animations must wait for real cancellation.
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (settled) throw failure ?? new Error(`${fixture}: reduced-motion verification completed before the media change`);
      await motion('reduce');
      await verification;
      if (failure) throw failure;
    };
    phase = 'loading fixture';
    await window.loadURL(`http://127.0.0.1:${address.port}/__footer_controls__`);
    await motion('no-preference');
    phase = 'setup';
    await window.webContents.executeJavaScript(`(${setupFooterSmoke.toString()})()`, true);
    window.focus();
    window.webContents.focus();
    window.webContents.sendInputEvent({ type: 'mouseMove', x: 1050, y: 400 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const hoverSamples = [];
    phase = 'distinct trusted hover';
    const sampleHovers = async (selectors) => {
      for (const selector of selectors) {
        window.focus();
        window.webContents.focus();
        const cardPoint = await window.webContents.executeJavaScript(`window.footerSmoke.cardHoverTarget(${JSON.stringify(selector)})`);
        if (cardPoint) {
          window.webContents.sendInputEvent({ type: 'mouseMove', ...cardPoint });
          await window.webContents.executeJavaScript(`window.footerSmoke.waitForCard(${JSON.stringify(selector)})`, true);
        }
        const point = await window.webContents.executeJavaScript(`window.footerSmoke.hoverTarget(${JSON.stringify(selector)})`);
        window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
        await window.webContents.executeJavaScript('window.footerSmoke.waitForHover()', true);
        const images = [];
        for (const time of [200, 460]) {
          const crop = await window.webContents.executeJavaScript(`window.footerSmoke.sampleHover(${time})`, true);
          images.push((await window.webContents.capturePage(crop)).toDataURL());
        }
        hoverSamples.push({ id: selector, images });
        await window.webContents.executeJavaScript('window.footerSmoke.smoothHoverReturn()', true);
        window.webContents.sendInputEvent({ type: 'mouseLeave', x: -1, y: -1 });
        await window.webContents.executeJavaScript('window.footerSmoke.hoverLeft()');
      }
    };
    await sampleHovers(['#bar-btn-mic', '#bar-btn-deafen', '#bar-btn-settings', '#media-btn-camera',
      '#media-btn-screen', '#media-btn-soundboard', '#btn-attach', '#btn-emoji', '#btn-format',
      '#btn-code', '.chat-format-toolbar [data-format="inline-code"]']);
    phase = 'native pointer';
    const point = await window.webContents.executeJavaScript('window.footerSmoke.pointerTarget()');
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    await window.webContents.executeJavaScript('window.footerSmoke.waitForHover()', true);
    await window.webContents.executeJavaScript('window.footerSmoke.pointerHover()');
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    await window.webContents.executeJavaScript('window.footerSmoke.pointerDown()');
    window.webContents.sendInputEvent({ type: 'mouseMove', x: 1050, y: 50 });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: 1050, y: 50 });
    await window.webContents.executeJavaScript('window.footerSmoke.hoverLeft()', true);
    phase = 'normal motion';
    await window.webContents.executeJavaScript('window.footerSmoke.normal()', true);
    phase = 'reduced motion';
    await verifyReducedMotion('footerSmoke');
    for (const id of ['media-btn-camera', 'btn-emoji']) {
      const point = await window.webContents.executeJavaScript(`window.footerSmoke.hoverTarget(${JSON.stringify(`#${id}`)})`);
      window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
      await window.webContents.executeJavaScript('window.footerSmoke.waitForHover()', true);
      await window.webContents.executeJavaScript('window.footerSmoke.reducedHovered()');
      window.webContents.sendInputEvent({ type: 'mouseMove', x: 1050, y: 400 });
      await window.webContents.executeJavaScript('window.footerSmoke.hoverLeft()');
    }
    await motion('no-preference');
    phase = 'cleanup';
    await window.webContents.executeJavaScript('window.footerSmoke.cleanup()', true);
    phase = 'stage setup';
    await window.webContents.executeJavaScript(`(${setupStageSmoke.toString()})()`, true);
    phase = 'stage trusted hover';
    await sampleHovers(['#stage-btn-mic', '#stage-btn-deafen', '#stage-btn-camera', '#stage-btn-screen',
      '#stage-btn-overlay', '#stage-btn-soundboard', '#stage-btn-leave', '.stage-watch-btn']);
    phase = 'stage keyboard';
    await window.webContents.executeJavaScript('window.stageSmoke.keyboardTarget()');
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await window.webContents.executeJavaScript('window.stageSmoke.keyboardFocused()', true);
    phase = 'stage broadcasting';
    window.webContents.sendInputEvent({ type: 'mouseLeave', x: -1, y: -1 });
    await window.webContents.executeJavaScript('window.stageSmoke.shareAndWatch()', true);
    await sampleHovers(['#stage-btn-screen', '#stage-btn-overlay', '#stage-btn-stop-share', '#btn-stage-quick-stop',
      '.stage-volume-btn', '.stage-stopwatch-btn', '.stage-fullscreen-btn']);
    phase = 'stage normal motion';
    await window.webContents.executeJavaScript('window.stageSmoke.normal()', true);
    phase = 'stage reduced motion';
    await verifyReducedMotion('stageSmoke');
    await motion('no-preference');
    phase = 'stage cleanup';
    const stageChecks = await window.webContents.executeJavaScript('window.stageSmoke.cleanup()', true);
    const checks = await window.webContents.executeJavaScript('window.footerSmoke.checkCount()');
    phase = 'writing motion samples';
    const samples = await window.webContents.executeJavaScript(
      `(${renderMotionSamples.toString()})(${JSON.stringify(hoverSamples)})`);
    const prefix = 'data:image/png;base64,';
    if (!samples.startsWith(prefix)) throw new Error('Motion contact sheet did not produce a PNG.');
    fs.writeFileSync(path.join(clientRoot, 'dist-test', 'control-motion-samples.png'), Buffer.from(samples.slice(prefix.length), 'base64'));
    console.log(`Footer/composer/stage controls smoke: ${checks + stageChecks} checks passed (motion, layout, PTT, reduced motion, lifecycle)`);
    await finish(0);
  }).catch(async (error) => { console.error(`Footer/composer smoke failed during ${phase}`, error); await finish(1); });
}

async function renderMotionSamples(samples) {
  // Compose the captured pixels without resizing the offscreen compositor after teardown.
  const canvas = document.createElement('canvas');
  canvas.width = 1100;
  canvas.height = Math.ceil(samples.length / 3) * 170 + 40;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Motion contact sheet canvas is unavailable.');
  context.fillStyle = '#18191d';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textBaseline = 'top';
  await document.fonts.ready;
  for (const [index, row] of samples.entries()) {
    if (row.images.length !== 2) throw new Error('Each control needs both captured motion samples.');
    const x = 20 + index % 3 * 360, y = 20 + Math.floor(index / 3) * 170;
    context.fillStyle = 'white';
    context.font = 'bold 14px Inter, sans-serif';
    context.fillText(row.id, x, y);
    for (const [frame, source] of row.images.entries()) {
      const image = new Image();
      image.src = source;
      await image.decode();
      const scale = Math.min(145 / image.naturalWidth, 105 / image.naturalHeight);
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      const left = x + frame * 160;
      context.font = '11px Inter, sans-serif';
      context.fillText(`${[200, 460][frame]}ms`, left, y + 24);
      context.drawImage(image, left + (145 - width) / 2, y + 43 + (105 - height) / 2, width, height);
    }
  }
  return canvas.toDataURL('image/png');
}

async function setupFooterSmoke() {
  const [{ MainView }, { voiceStore: voice }, { settingsStore: settings }, { serverStore: server },
    { appEvents }, { networkClient }, { soundEffects }, { bindChatComposerMotion }, { sessionManager },
    { renderFormattingToolbar }] = await Promise.all([
    import('/views/MainView.ts'), import('/stores/voiceStore.ts'), import('/stores/settingsStore.ts'),
    import('/stores/serverStore.ts'), import('/core/EventBus.ts'),
    import('/core/NetworkClient.ts'), import('/core/SoundEffects.ts'), import('/views/FooterControlsMotion.ts'),
    import('/core/SessionManager.ts'),
    import('/views/FormattingToolbar.ts'),
  ]);
  sessionManager.install();
  const session = sessionManager.create('footer.test', 7890, 'Footer');
  sessionManager.activate(session.key);
  networkClient.send = () => {};
  soundEffects.play = () => {};
  navigator.mediaDevices.getUserMedia = async () => { throw new Error('Footer fixture does not permit hardware capture'); };
  navigator.mediaDevices.enumerateDevices = async () => [
    { deviceId: 'default', kind: 'audiooutput', label: 'System output', groupId: 'audio' },
  ];
  const user = { id: 'footer-user', sessionId: 'footer-session', clientId: 'footer-client',
    nickname: 'Footer', status: 'ONLINE', joinedAt: 1 };
  server.setServerDetails({
    id: 'footer-server', name: 'Footer fixture', createdAt: 1, maxUsers: 10, voiceStates: {},
    channels: [{ id: 'footer-voice', name: 'Footer voice', type: 'VOICE', position: 0, botCommandsEnabled: true }],
    members: [user], knownMembers: [user], roles: [], userRoles: [],
    myPermissions: 2147483647, ownerId: user.id,
  }, user);
  settings.inputMode = 'push_to_talk';
  voice.isMuted = voice.isDeafened = voice.serverMuted = voice.serverDeafened = false;
  voice.setChannel('footer-voice', session.key);
  voice.setMicrophoneState(false, false);
  const root = document.getElementById('app');
  const view = new MainView(root);
  view.render();
  // The composer binder is wired separately by ChatView; keep this fixture independent
  // of message-toolbar behavior and native file dialogs.
  const composer = document.createElement('section');
  composer.style.cssText = 'position:fixed;right:10px;top:10px;width:500px';
  composer.innerHTML = `<div class="chat-input-container">${renderFormattingToolbar()}<div class="chat-input-wrapper">
    <button id="btn-attach" class="chat-attach-btn"><span class="material-symbols-outlined">attach_file</span></button>
    <button id="btn-emoji" class="chat-attach-btn"><span class="material-symbols-outlined">mood</span></button>
    <button id="btn-format" class="chat-attach-btn"><span class="material-symbols-outlined">format_size</span></button>
    <button id="btn-conceal" class="chat-attach-btn"><span class="material-symbols-outlined">visibility_off</span></button>
    <textarea class="chat-input-field"></textarea>
    <button id="btn-send-message" class="btn"><span class="material-symbols-outlined">send</span></button>
    </div></div>
    <div class="chat-message-actions">
      <button class="chat-attach-btn" data-message-action="emoji"><span class="material-symbols-outlined">add_reaction</span></button>
      <button data-message-action="reply"><span class="material-symbols-outlined">reply</span></button>
    </div>`;
  const formatPanel = composer.querySelector('.chat-format-panel');
  formatPanel.inert = false;
  formatPanel.classList.add('is-open');
  formatPanel.setAttribute('aria-hidden', 'false');
  document.body.append(composer);
  let offComposer = bindChatComposerMotion(composer);
  await document.fonts.ready;
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const delay = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const finishAnimations = async (items, { allowCancellation = true } = {}) => {
    let timeout;
    try {
      await Promise.race([
        (async () => {
          await Promise.all(items.map(animation => animation.finished.catch(error => {
            if (!allowCancellation || error.name !== 'AbortError') throw error;
          })));
          // The finish handlers remove artwork after the finished promises settle.
          await frame();
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Control animations did not finish: ' + JSON.stringify(
            items.map(animation => ({
              button: animation.effect?.target?.closest('button')?.id,
              state: animation.playState, pending: animation.pending,
              time: animation.currentTime, rate: animation.playbackRate,
              timing: animation.effect?.getTiming(),
            })),
          ))), 10_000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  };
  const mic = () => root.querySelector('#bar-btn-mic');
  const glyph = (button) => button.querySelector(':scope > .audio-state-icon, :scope > .material-symbols-outlined');
  const animations = (button) => glyph(button).getAnimations();
  const enter = (button) => button.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
  const rect = (element) => JSON.stringify(element.getBoundingClientRect().toJSON());
  const footerButtons = () => [...root.querySelectorAll('.user-quick-actions button, .user-media-bar button')];
  const motionCount = () => footerButtons()
    .reduce((count, button) => count + animations(button).length, 0);
  // The toolbar's own hide button only shows on compact layouts, in place of #btn-conceal.
  const composerButtons = () => [...composer.querySelectorAll('#btn-attach, #btn-emoji, #btn-format, #btn-conceal, .chat-format-toolbar > button:not(.chat-format-conceal)')];
  const composerMotionCount = () => composerButtons().reduce((count, button) => count + animations(button).length, 0);
  const controlAnimations = () => [...footerButtons(), ...composerButtons()].flatMap(animations);
  let pointerBounds;
  let selectedHover;
  let trustedHover = false;
  let hoverBounds;
  let hoverText;
  let previousSample;
  let cardPointerTarget;

  window.footerSmoke = {
    checkCount: () => checks,
    finishAnimations,
    async cardHoverTarget(selector) {
      const control = document.querySelector(selector);
      const card = control?.closest('.stage-card, .stage-mini-card, .stage-focused-main');
      if (!card) return null;
      control.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      await frame();
      const bounds = card.getBoundingClientRect();
      const left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right);
      const top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
      for (const xFraction of [0.1, 0.9, 0.5]) {
        for (const yFraction of [0.1, 0.9, 0.5]) {
          const x = Math.round(left + (right - left) * xFraction);
          const y = Math.round(top + (bottom - top) * yFraction);
          const hit = document.elementFromPoint(x, y);
          if (hit && card.contains(hit) && !hit.closest('button')) {
            cardPointerTarget = { x, y };
            return cardPointerTarget;
          }
        }
      }
      throw new Error(`${selector}: no visible card surface for native hover: ${JSON.stringify({
        bounds: bounds.toJSON(), viewport: { width: innerWidth, height: innerHeight },
      })}`);
    },
    async waitForCard(selector) {
      const card = document.querySelector(selector).closest('.stage-card, .stage-mini-card, .stage-focused-main');
      for (let attempt = 0; attempt < 100 && !card.matches(':hover'); attempt++) await delay(20);
      check(card.matches(':hover'), `${selector}: native pointer reached its card: ${JSON.stringify({
        point: cardPointerTarget, bounds: card.getBoundingClientRect().toJSON(),
        hit: document.elementFromPoint(cardPointerTarget.x, cardPointerTarget.y)?.outerHTML.slice(0, 250),
        viewport: { width: innerWidth, height: innerHeight },
      })}`);
      // Preserve existing card lift/scale; measure the button only once its parent settles.
      await Promise.all(card.getAnimations().map((animation) => animation.finished));
      await frame();
    },
    hoverTarget(selector) {
      selectedHover = document.querySelector(selector);
      check(!!selectedHover, `${selector}: control exists`);
      trustedHover = false;
      selectedHover.addEventListener('pointerenter', (event) => { trustedHover = event.isTrusted; }, { once: true });
      hoverBounds = rect(selectedHover);
      hoverText = glyph(selectedHover).textContent;
      previousSample = null;
      const bounds = selectedHover.getBoundingClientRect();
      return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
    },
    async waitForHover() {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (trustedHover && selectedHover.matches(':hover')) return;
        await delay(20);
      }
      throw new Error(`${selectedHover.id}: missing trusted hover (trusted=${trustedHover}, hovered=${selectedHover.matches(':hover')})`);
    },
    async sampleHover(time) {
      const button = selectedHover;
      check(trustedHover && button.matches(':hover'), `${button.id}: trusted Electron hover reached the button`);
      const effects = button.getAnimations({ subtree: true });
      check(effects.length > 0, `${button.id}: hover starts a visible effect`);
      for (const effect of effects) {
        effect.pause();
        effect.currentTime = time;
      }
      await frame();
      check(rect(button) === hoverBounds, `${button.id || button.className}: trusted hover keeps the target stationary`);
      check(glyph(button).textContent === hoverText, `${button.id}: hover does not change real state glyph`);
      const layer = button.querySelector('.control-motion-decoration');
      if (layer) {
        check(layer.getAttribute('aria-hidden') === 'true' && getComputedStyle(layer).pointerEvents === 'none',
          `${button.id}: decoration is inaccessible and cannot intercept pointer events`);
        const artwork = layer.getBoundingClientRect();
        const icon = glyph(button).getBoundingClientRect();
        check(Math.abs(artwork.x + artwork.width / 2 - icon.x - icon.width / 2) < 1.25
          && Math.abs(artwork.y + artwork.height / 2 - icon.y - icon.height / 2) < 1.25,
        `${button.id || button.className}: artwork stays centered on the glyph, including text buttons`);
      }
      const expected = {
        'media-btn-camera': 'camera', 'media-btn-screen': 'screen', 'media-btn-soundboard': 'music',
        'btn-emoji': 'laugh',
        'stage-btn-camera': 'camera', 'stage-btn-screen': 'screen', 'stage-btn-soundboard': 'music',
        'stage-btn-overlay': 'overlay', 'stage-btn-stop-share': 'screen', 'btn-stage-quick-stop': 'stop',
        'stage-watch-btn': 'watch', 'stage-volume-btn': 'volume', 'stage-fullscreen-btn': 'fullscreen',
      }[button.id || button.classList[0]];
      if (expected) check(layer?.dataset.motion === expected, `${button.id}: its own function-specific artwork is present`);
      if (button.dataset.format === 'inline-code') check(layer?.dataset.motion === 'code', 'Inline code retains its function-specific artwork');
      const sample = JSON.stringify([glyph(button), ...button.querySelectorAll('.control-motion-decoration svg *')]
        .map((element) => [getComputedStyle(element).transform, getComputedStyle(element).opacity]));
      if (previousSample) check(sample !== previousSample, `${button.id}: sampled frames show meaningful progression`);
      previousSample = sample;
      const bounds = button.getBoundingClientRect();
      return { x: Math.floor(bounds.x) - 4, y: Math.floor(bounds.y) - 4,
        width: Math.ceil(bounds.width) + 8, height: Math.ceil(bounds.height) + 8 };
    },
    async hoverLeft() {
      for (let attempt = 0; attempt < 100 && selectedHover.matches(':hover'); attempt++) await delay(20);
      check(!selectedHover.matches(':hover'), 'Native pointer leave reached the renderer');
      check(animations(selectedHover).length === 0, 'Trusted pointer leave cancels glyph motion');
      check(!selectedHover.querySelector('.control-motion-decoration'), 'Trusted pointer leave removes decoration');
      check(getComputedStyle(glyph(selectedHover)).opacity === '1', 'Trusted pointer leave restores base glyph');
    },
    async smoothHoverReturn(button = selectedHover) {
      const layer = button.querySelector('.control-motion-decoration');
      if (!layer || !['screen', 'overlay'].includes(layer.dataset.motion)) return;
      const effects = button.getAnimations({ subtree: true });
      const sample = async (time) => {
        for (const effect of effects) {
          effect.pause();
          effect.currentTime = time;
        }
        await frame();
        return [Number(getComputedStyle(glyph(button)).opacity), Number(getComputedStyle(layer).opacity)];
      };
      const start = await sample(0);
      check(start[0] === 1 && start[1] === 0, `${button.id}: animation starts on the exact original icon`);
      const middle = await sample(380);
      check(middle[0] === 0 && middle[1] === 1, `${button.id}: function-specific artwork remains clear mid-animation`);
      const returning = await sample(620);
      check(returning.every((opacity) => opacity > 0 && opacity < 1)
        && Math.abs(returning[0] + returning[1] - 1) < 0.001, `${button.id}: artwork blends back instead of cutting`);
      const end = await sample(759);
      check(end[0] > 0.999 && end[1] < 0.001, `${button.id}: original icon is restored before animation cleanup`);
      for (const part of layer.querySelectorAll('[data-arrow], [data-window], [data-stop]')) {
        const frames = part.getAnimations()[0].effect.getKeyframes();
        check(frames[0].transform === frames.at(-1).transform && frames[0].opacity === frames.at(-1).opacity,
          `${button.id}: animated parts return to their starting pose`);
      }
      const finished = new Promise((resolve) => animations(button)[0].addEventListener('finish', resolve, { once: true }));
      for (const effect of effects) effect.finish();
      await finished;
      check(!button.querySelector('.control-motion-decoration') && animations(button).length === 0
        && getComputedStyle(glyph(button)).opacity === '1', `${button.id}: completion leaves only the unchanged real icon`);
    },
    reducedHovered() {
      check(trustedHover && selectedHover.matches(':hover'), 'Reduced-motion test uses trusted pointer entry');
      check(animations(selectedHover).length === 0 && !selectedHover.querySelector('.control-motion-decoration'),
        'Trusted hover respects reduced motion, including decorative parts');
    },
    pointerTarget() {
      const button = root.querySelector('#bar-btn-settings');
      pointerBounds = rect(button);
      return window.footerSmoke.hoverTarget('#bar-btn-settings');
    },
    pointerHover() {
      const button = root.querySelector('#bar-btn-settings');
      check(button.matches(':hover') && animations(button).length === 1, 'Native pointer entry triggers actual hover motion');
    },
    async pointerDown() {
      const button = root.querySelector('#bar-btn-settings');
      for (let attempt = 0; attempt < 100 && !button.matches(':active'); attempt++) await delay(20);
      check(button.matches(':active'), 'Native mouse down exercises pressed CSS');
      check(rect(button) === pointerBounds && getComputedStyle(button).transform === 'none',
        'Native press does not shrink or move the hit box');
    },
    async normal() {
      await finishAnimations(controlAnimations());
      check(motionCount() === 0, 'No autoplay motion on initial render');
      check(composerMotionCount() === 0, 'Composer buttons do not animate at rest');
      const camera = root.querySelector('#media-btn-camera');
      const screen = root.querySelector('#media-btn-screen');
      const cameraArrow = root.querySelector('[data-audio-device="camera"]');
      const noiseArrow = root.querySelector('[data-audio-device="noise"]');
      check(cameraArrow?.parentElement === camera.parentElement && noiseArrow?.parentElement.contains(root.querySelector('#sidebar-btn-rnnoise')),
        'Camera and noise quick chevrons sit beside, not inside, their existing primary toggles');
      check(cameraArrow?.getAttribute('aria-haspopup') === 'dialog' && noiseArrow?.getAttribute('aria-haspopup') === 'dialog',
        'New footer quick selectors expose the established accessible dialog affordance');
      check(Math.abs(camera.parentElement.getBoundingClientRect().width - screen.getBoundingClientRect().width) < 1
        && cameraArrow.getBoundingClientRect().height === camera.getBoundingClientRect().height,
      'Camera plus chevron keeps an equal-width media group and full-height stationary hit boxes');
      const checkJoinedControl = (primary, arrow, name) => {
        const mainStyle = getComputedStyle(primary);
        const arrowStyle = getComputedStyle(arrow);
        const groupStyle = getComputedStyle(primary.parentElement);
        check(Math.abs(primary.getBoundingClientRect().right - arrow.getBoundingClientRect().left) < 0.5
          && primary.getBoundingClientRect().height === arrow.getBoundingClientRect().height,
        `${name}: primary action and chevron share a flush, full-height edge`);
        check(mainStyle.backgroundColor === 'rgba(0, 0, 0, 0)' && arrowStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
          && mainStyle.borderRightColor === 'rgba(0, 0, 0, 0)' && groupStyle.boxShadow !== 'none',
        `${name}: only the shared group paints its background and border`);
        check(mainStyle.borderTopRightRadius === '0px' && arrowStyle.borderTopLeftRadius === '0px',
          `${name}: no rounded seam separates the chevron from the primary action`);
      };
      checkJoinedControl(camera, cameraArrow, 'Camera');
      checkJoinedControl(root.querySelector('#sidebar-btn-rnnoise'), noiseArrow, 'Noise suppression');
      const cameraGlyph = glyph(camera);
      enter(camera);
      const cameraHover = animations(camera)[0];
      const viewfinder = camera.querySelector('.control-motion-decoration');
      appEvents.emit('voice.state_updated');
      await delay();
      check(glyph(camera) === cameraGlyph && animations(camera)[0] === cameraHover
        && camera.querySelector('.control-motion-decoration') === viewfinder,
      'Unchanged voice events preserve media glyphs and running hover');
      voice.isCameraOn = voice.isScreenSharing = true;
      appEvents.emit('voice.state_updated');
      await delay();
      check(glyph(camera).textContent === 'videocam_off' && glyph(screen).textContent === 'stop_screen_share',
        'Media state updates preserve stop-camera/stop-share meanings');
      check(!camera.querySelector('.control-motion-decoration') && animations(camera).length === 1,
        'State change replaces camera hover with short feedback');
      await finishAnimations([camera.parentElement, screen].flatMap(control => control.getAnimations({ subtree: true })));
      check(camera.getAnimations().length === 0 && screen.getAnimations().length === 0,
        'Active media retains static status styling without perpetual button pulses');
      checkJoinedControl(camera, cameraArrow, 'Active camera');
      const activeCameraBackground = getComputedStyle(camera.parentElement).backgroundColor;
      cameraArrow.setAttribute('aria-expanded', 'true');
      await finishAnimations(camera.parentElement.getAnimations({ subtree: true }));
      check(getComputedStyle(camera.parentElement).backgroundColor === activeCameraBackground,
        'Opening camera options retains the shared active-camera status surface');
      cameraArrow.setAttribute('aria-expanded', 'false');
      enter(camera);
      check(getComputedStyle(glyph(camera)).opacity === '1'
        && glyph(camera).textContent === 'videocam_off', 'Camera hover never hides the stop-camera glyph');
      enter(screen);
      check(!!screen.querySelector('[data-stop]') && !screen.querySelector('[data-arrow]'),
        'Active screen hover keeps a stop symbol, not a misleading share arrow');
      await window.footerSmoke.smoothHoverReturn(screen);
      camera.disabled = true;
      await delay();
      check(animations(camera).length === 0 && !camera.querySelector('.control-motion-decoration'),
        'Disabling a control cancels in-flight artwork');
      camera.disabled = false;
      voice.isCameraOn = voice.isScreenSharing = false;
      appEvents.emit('voice.state_updated');
      await finishAnimations(controlAnimations());
      for (const button of composerButtons()) {
        const bounds = rect(button);
        const inputBounds = rect(composer.querySelector('textarea'));
        enter(button);
        const hover = animations(button)[0];
        const replacesGlyph = ['mood', 'code'].includes(glyph(button).textContent.trim());
        const duration = ['mood', 'code', 'attach_file', 'format_size', 'visibility_off'].includes(glyph(button).textContent.trim()) ? 760 : 480;
        check(hover?.effect.getTiming().duration === duration, `${button.id || button.dataset.format} has a finite glyph-specific hover`);
        hover.pause();
        hover.currentTime = 80;
        check(replacesGlyph
          ? getComputedStyle(glyph(button)).opacity === '0' && !!button.querySelector('.control-motion-decoration')
          : getComputedStyle(glyph(button)).opacity === '1' && getComputedStyle(glyph(button)).transform !== 'none',
          `${button.id || button.dataset.format} animates its actual glyph or its dedicated icon parts`);
        check(rect(button) === bounds && rect(composer.querySelector('textarea')) === inputBounds,
          `${button.id} hover preserves hit box and composer layout`);
        let clicks = 0;
        button.addEventListener('click', () => { clicks++; }, { once: true });
        button.click();
        check(clicks === 1 && animations(button).length === 1 && hover.playState === 'idle',
          `${button.id} click preserves action and replaces hover`);
        check(animations(button)[0].effect.getTiming().duration === 140, `${button.id} click feedback is short`);
        button.setAttribute('aria-expanded', 'true');
        await delay();
        check(animations(button).length === 1, `${button.id} state transitions do not queue`);
      }
      for (const button of composer.querySelectorAll('#btn-send-message, [data-message-action]')) {
        enter(button);
        button.click();
        button.classList.add('active');
        await delay();
        check(animations(button).length === 0, 'Send and floating message actions are outside composer motion scope');
      }
      await finishAnimations(controlAnimations());
      const disabled = composer.querySelector('#btn-code');
      disabled.disabled = true;
      enter(disabled);
      disabled.click();
      check(animations(disabled).length === 0, 'Disabled composer controls stay motionless');
      disabled.disabled = false;
      check(root.querySelectorAll('.user-quick-actions button').length === 6, 'Actual six footer controls rendered');
      const button = mic();
      const bounds = rect(button);
      const footerBounds = rect(root.querySelector('.user-control-bar'));
      const labelBounds = rect(button.querySelector('[data-ptt-mode]'));
      const offset = getComputedStyle(button.querySelector('[data-audio-icon]')).transform;
      enter(button);
      let animation = animations(button)[0];
      check(!!animation, 'Hover starts a glyph animation');
      animation.pause();
      animation.currentTime = 80;
      check(getComputedStyle(glyph(button)).transform !== 'none', 'Actual hover transform is applied');
      check(rect(button) === bounds && rect(root.querySelector('.user-control-bar')) === footerBounds,
        'Hover does not move button hit box or footer layout');
      check(rect(button.querySelector('[data-ptt-mode]')) === labelBounds, 'PTT label does not sway');
      check(getComputedStyle(button.querySelector('[data-audio-icon]')).transform === offset,
        'PTT icon vertical offset is preserved');
      check(animation.effect.getTiming().iterations === 1, 'Hover is one-shot');

      voice.setMicrophoneState(true, true);
      await delay();
      const changed = animations(button)[0];
      check(changed && changed !== animation && animation.playState === 'idle', 'PTT transition replaces hover instead of queuing');
      check(changed.effect.getTiming().duration === 140, 'PTT state feedback is short');
      changed.pause();
      changed.currentTime = 30;
      check(getComputedStyle(glyph(button)).transform !== 'none', 'State transition has a real visual transform');
      check(rect(button) === bounds, 'State transition keeps the target stationary');
      check(button.dataset.state === 'open' && button.querySelector('[data-audio-icon]').textContent === 'mic',
        'PTT open state stays correct');
      for (let i = 0; i < 12; i++) {
        voice.setMicrophoneState(i % 2 === 0, i % 2 === 0);
        await delay();
        check(animations(button).length <= 1, 'Rapid PTT never accumulates animations');
      }
      await finishAnimations(controlAnimations());
      check(motionCount() === 0, 'Rapid PTT settles without lingering motion');
      appEvents.emit('voice.state_updated');
      appEvents.emit('voice.microphone_updated');
      await delay();
      check(motionCount() === 0, 'Unchanged voice events do not retrigger animation');

      button.click();
      await delay();
      check(voice.isMuted && button.dataset.ptt === 'false' && button.querySelector('[data-ptt-mode]').hidden,
        'Manual mute still hides PTT text');
      check(animations(button).length === 1, 'Mute click and state update share one animation');
      voice.serverMuted = true;
      server.updateVoiceRestrictions(server.currentUser.id, voice);
      appEvents.emit('voice.state_updated');
      await delay();
      const badge = button.querySelector('[data-audio-block]');
      check(!badge.hidden && button.querySelector('[data-audio-icon]').textContent === 'mic_off',
        'Admin mute keeps the personal crossed-out microphone and adds its prohibition badge');
      check(getComputedStyle(badge).backgroundColor === getComputedStyle(root.querySelector('.user-control-bar')).backgroundColor,
        'Prohibition badge keeps contrasting panel background');
      check(getComputedStyle(glyph(button)).opacity === '1', 'State feedback does not fade the prohibition badge');
      voice.serverMuted = false;
      server.updateVoiceRestrictions(server.currentUser.id, voice);
      voice.isMuted = false;
      appEvents.emit('voice.state_updated');
      const deafen = root.querySelector('#bar-btn-deafen');
      deafen.click();
      await delay();
      check(voice.isDeafened && animations(deafen).length === 1, 'Deafen click animates and still changes state');
      deafen.click();
      await finishAnimations(controlAnimations());

      const arrow = root.querySelector('[data-audio-device="output"]');
      const arrowBounds = rect(arrow);
      arrow.click();
      await delay();
      check(arrow.getAttribute('aria-expanded') === 'true' && !!document.querySelector('.audio-device-popover'),
        'Animated output arrow still opens device panel');
      check(animations(arrow).length === 1 && rect(arrow) === arrowBounds, 'Arrow click animates glyph without target drift');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await delay();
      check(arrow.getAttribute('aria-expanded') === 'false', 'Device panel still closes via keyboard');
      check(animations(arrow).length === 1, 'External expanded-state change animates the arrow');
      const unrelated = root.querySelector('#btn-invite-friends');
      enter(unrelated);
      check(glyph(unrelated).getAnimations().length === 0, 'Buttons outside lower-left quick controls do not wiggle');
      const settingsButton = root.querySelector('#bar-btn-settings');
      enter(settingsButton);
      check(animations(settingsButton).length === 1, 'Settings icon also sways');
      enter(root.querySelector('#bar-btn-disconnect'));
      check(animations(root.querySelector('#bar-btn-disconnect')).length === 1, 'Disconnect icon also sways');
      check(getComputedStyle(button).transitionDuration.includes('0.12s'), 'Color state feedback is animated');
      const hoverControls = [...footerButtons(), ...composerButtons()];
      for (const control of hoverControls) {
        enter(control);
      }
      // A slower animation timeline exposes assertions that incorrectly rely on wall-clock sleeps.
      for (const effect of hoverControls.flatMap(control => control.getAnimations({ subtree: true }))) {
        effect.updatePlaybackRate(0.25);
      }
      const hovers = controlAnimations();
      check(hovers.length > 0 && hovers.every(animation => animation.effect.getTiming().iterations === 1),
        'Footer and composer hovers are finite one-shot animations');
      await finishAnimations(hovers, { allowCancellation: false });
      check(motionCount() === 0 && composerMotionCount() === 0, 'Every function-specific hover ends without looping');
      check(!document.querySelector('.control-motion-decoration'), 'Completed hover artwork is removed automatically');
      // Keep real active motion alive while the host changes the OS media feature.
      enter(settingsButton);
      animations(settingsButton)[0].pause();
      enter(composer.querySelector('#btn-emoji'));
      animations(composer.querySelector('#btn-emoji'))[0].pause();
      enter(camera);
      animations(camera)[0].pause();
    },
    async reduced() {
      await finishAnimations(controlAnimations());
      check(matchMedia('(prefers-reduced-motion: reduce)').matches, 'Real reduced-motion media feature updated at runtime');
      check(motionCount() === 0, 'Runtime reduced motion cancels in-flight glyph animations');
      check(composerMotionCount() === 0, 'Runtime reduced motion cancels composer animations too');
      check(!document.querySelector('.control-motion-decoration'), 'Runtime reduced motion removes all decorative layers');
      for (const button of composerButtons()) {
        enter(button);
        button.click();
        button.setAttribute('aria-expanded', 'false');
        await delay();
        check(animations(button).length === 0, 'Reduced motion suppresses composer hover, click and state feedback');
        check(getComputedStyle(button).transitionDuration === '0s', 'Reduced motion disables composer CSS transitions');
      }
      enter(mic());
      mic().click();
      voice.setMicrophoneState(true, true);
      await delay();
      check(motionCount() === 0, 'Reduced motion suppresses hover, click and PTT transitions');
      check(getComputedStyle(mic()).transitionDuration === '0s', 'Reduced motion also removes CSS color transitions');
    },
    async cleanup() {
      await frame();
      check(!matchMedia('(prefers-reduced-motion: reduce)').matches, 'Motion preference re-enabled');
      check(motionCount() === 0, 'Re-enabling motion does not autoplay');
      check(composerMotionCount() === 0, 'Re-enabling motion does not autoplay composer animations');
      for (let i = 0; i < 3; i++) {
        const button = composer.querySelector('#btn-code');
        enter(button);
        check(animations(button).length === 1, 'Composer motion resumes after preference change/rebinding');
        offComposer();
        check(animations(button).length === 0, 'Composer cleanup cancels active animation');
        enter(button);
        button.click();
        button.setAttribute('aria-expanded', String(i % 2 === 0));
        await delay();
        check(animations(button).length === 0, 'Composer cleanup removes listeners and observer on connected DOM');
        offComposer = bindChatComposerMotion(composer);
      }
      offComposer();
      composer.remove();
      enter(mic());
      check(animations(mic()).length === 1, 'Hover resumes after preference change');
      for (let i = 0; i < 3; i++) {
        const oldFooter = root.querySelector('.user-control-bar');
        const oldButton = mic();
        view.render();
        check(animations(oldButton).length === 0, 'Re-render cancels previous animations');
        // Keep old nodes connected to detect forgotten listeners/observers, not just isConnected guards.
        document.body.append(oldFooter);
        enter(oldButton);
        oldButton.dataset.state = 'obsolete';
        await delay();
        check(animations(oldButton).length === 0, 'Re-render removes old listeners and observer');
        oldFooter.remove();
        enter(mic());
        check(animations(mic()).length === 1, 'Re-render binds exactly one new animation');
      }
      const button = mic();
      view.destroy();
      check(animations(button).length === 0, 'Destroy cancels running motion');
      enter(button);
      button.click();
      button.dataset.state = 'destroyed';
      await delay();
      check(animations(button).length === 0, 'Destroy removes motion listeners and observer on connected DOM');
      voice.setChannel(null);
      sessionManager.remove(session.key);
      return checks;
    },
  };
}

async function setupStageSmoke() {
  const [{ VoiceStageView }, { voiceStore: voice }, { settingsStore: settings }, { serverStore: server },
    { participantManager: participants }, { appEvents },
    { overlayBridgeService }, { overlayConfigModal }, { soundboardModal }, { sessionManager }, { VideoDiagnosticsSampler }] = await Promise.all([
    import('/views/VoiceStageView.ts'), import('/stores/voiceStore.ts'), import('/stores/settingsStore.ts'),
    import('/stores/serverStore.ts'), import('/core/ParticipantManager.ts'), import('/core/EventBus.ts'),
    import('/core/OverlayBridgeService.ts'),
    import('/views/OverlayConfigModal.ts'), import('/views/SoundboardModal.ts'),
    import('/core/SessionManager.ts'),
    import('/core/webrtc/videoDiagnostics.ts'),
  ]);
  const session = sessionManager.create('stage.test', 7890, 'Local');
  session.client.send = () => {};
  sessionManager.activate(session.key);
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const delay = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  const root = document.getElementById('app');
  const local = { id: 'stage-local', sessionId: 'stage-local-session', clientId: 'stage-local-client',
    nickname: 'Local', status: 'ONLINE', joinedAt: 1 };
  const remote = { ...local, id: 'stage-remote', sessionId: 'stage-remote-session', nickname: 'Remote' };
  const channel = { id: 'stage-channel', name: 'Stage motion', type: 'VOICE', position: 0, botCommandsEnabled: true };
  server.setServerDetails({
    id: 'stage-server', name: 'Stage fixture', createdAt: 1, maxUsers: 10, voiceStates: {},
    channels: [channel], members: [local, remote], knownMembers: [local, remote], roles: [], userRoles: [],
    myPermissions: 2147483647, ownerId: local.id,
  }, local);
  settings.screenShareTelemetryEnabled = false;
  voice.setChannel(channel.id, session.key);
  voice.isMuted = voice.isDeafened = voice.serverMuted = voice.serverDeafened = false;
  voice.isCameraOn = false;
  voice.setScreenSharing(false);
  participants.setUsers([local, remote]);
  for (const user of [local, remote]) {
    participants.updateVoiceState({
      userId: user.id, sessionId: user.sessionId, channelId: channel.id, isSpeaking: false,
      isMuted: false, isDeafened: false, isCameraOn: user === remote, isScreenSharing: user === remote,
      screenShareIds: user === remote ? ['remote-share', 'remote-share-two'] : [],
    });
  }
  let overlayActive = false;
  const originalOverlayActive = overlayBridgeService.isActive;
  const originalOverlayOpen = overlayConfigModal.open;
  const originalSoundboardOpen = soundboardModal.open;
  const actions = { camera: 0, picker: 0, overlay: 0, soundboard: 0, stop: 0, leave: 0, fullscreen: 0 };
  overlayBridgeService.isActive = () => overlayActive;
  overlayConfigModal.open = () => { actions.overlay++; };
  soundboardModal.open = () => { actions.soundboard++; };
  const offPicker = appEvents.on('modal.open_screenshare_picker', () => {
    actions.picker++;
    appEvents.emit('modal.screenshare_picker_opened');
  });
  const diagnosticParticipant = participants.get(remote.sessionId);
  const originalCameraStream = diagnosticParticipant.remoteStream;
  const diagnosticCanvas = document.createElement('canvas');
  diagnosticCanvas.width = diagnosticCanvas.height = 16;
  diagnosticCanvas.getContext('2d').fillRect(0, 0, 16, 16);
  const diagnosticStream = diagnosticCanvas.captureStream(0);
  diagnosticParticipant.remoteStream = diagnosticStream;
  // iOS WebKit plays but never paints a <video> parsed in a windowless document (a template) and
  // then adopted, and Chromium hides the difference after insertion: catch it on the way in.
  const windowlessVideos = [];
  const insertions = [[Node.prototype, ['appendChild', 'insertBefore', 'replaceChild']],
    [Element.prototype, ['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren']]];
  const originalInsertions = insertions.flatMap(([prototype, names]) => names.map(name => [prototype, name, prototype[name]]));
  for (const [prototype, name, original] of originalInsertions) {
    prototype[name] = function (...nodes) {
      for (const node of nodes) {
        if (!(node instanceof Node) || node.ownerDocument === document) continue;
        const videos = node instanceof Element && node.matches('video') ? [node] : [...(node.querySelectorAll?.('video') ?? [])];
        if (videos.length) windowlessVideos.push(videos.map(video => video.className).join(' '));
      }
      return original.apply(this, nodes);
    };
  }
  const stage = new VoiceStageView(root);
  const codecStats = new Map([
    ['first-capability', { type: 'codec', mimeType: 'video/AV1' }],
    ['actual-video', { type: 'codec', mimeType: 'video/H264' }],
    ['audio', { type: 'codec', mimeType: 'audio/opus' }],
    ['repair', { type: 'codec', mimeType: 'video/rtx' }],
    ['invalid', { type: 'codec', mimeType: 42 }],
  ]);
  const sampler = new VideoDiagnosticsSampler();
  const readCodec = codecId => {
    const stats = new Map(codecStats);
    stats.set('rtp-video', { id: 'rtp-video', type: 'outbound-rtp', kind: 'video', codecId, timestamp: 1000 });
    return sampler.sampleOutbound({}, stats)[0]?.codec ?? null;
  };
  check(readCodec() === null, 'Absent RTP codecId must not turn the first capability into a reported codec');
  check(readCodec('missing') === null, 'Missing codec reports stay unknown instead of guessing AV1');
  check(readCodec('actual-video') === 'H264', 'Stage codec comes from the exact RTP reference');
  check(readCodec('first-capability') === 'AV1', 'Referenced AV1 remains visible when it is the actual RTP codec');
  for (const id of ['audio', 'repair', 'invalid']) {
    check(readCodec(id) === null, `${id}: non-video, repair and malformed codecs are not reported as screen encoding`);
  }
  // Exercise the actual button wiring without physical media, native windows or leaving a real call.
  stage.toggleCamera = async () => { actions.camera++; };
  stage.handleStopStreaming = async () => { actions.stop++; };
  stage.leaveVoice = () => { actions.leave++; };
  stage.toggleVideoFullscreen = async () => { actions.fullscreen++; };
  stage.setChannel(channel.id);
  await document.fonts.ready;
  await delay(200);
  const button = (selector) => root.querySelector(selector);
  const glyph = (control) => control.querySelector(':scope > .audio-state-icon, :scope > .material-symbols-outlined');
  const animations = (control) => glyph(control).getAnimations();
  const finishAnimations = window.footerSmoke.finishAnimations;
  const enter = (control) => control.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
  const leave = (control) => control.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
  const buttons = () => [...root.querySelectorAll('.voice-stage-container button')]
    .filter(control => !control.closest('[data-ui-closing]'));
  const motionCount = () => buttons().reduce((count, control) => count + animations(control).length, 0);
  const rect = (element) => JSON.stringify(element.getBoundingClientRect().toJSON());
  check(motionCount() === 0, 'Actual stage has no autoplay motion');
  check(button('.stage-watch-btn') && button('.stage-fullscreen-btn'), 'Actual participant media controls render');
  check(getComputedStyle(button('.screen-audio-badge')).display === 'none', 'Inactive audio badge is hidden');
  const copyButton = button('.stage-diagnostics-btn');
  check(copyButton && getComputedStyle(copyButton).display === 'none', 'Video diagnostics controls are hidden when telemetry is off');
  const originalCollect = stage.telemetry.collect;
  const originalTiles = stage.getTelemetryTiles;
  const originalClipboard = navigator.clipboard.writeText;
  const originalTelemetryMode = settings.screenShareTelemetryMode;
  let copied = '';
  let copyCount = 0;
  const diagnosticTile = stage.getTelemetryTiles()[0];
  const fakeSnapshot = {
    kind: 'receiver', media: 'camera', transport: 'p2p', sampledAt: new Date().toISOString(),
    documentVisibility: 'visible',
    requested: null, capture: null, streams: [], playback: null, readErrors: 0,
  };
  try {
    stage.getTelemetryTiles = () => [diagnosticTile];
    stage.telemetry.collect = async () => structuredClone(fakeSnapshot);
    navigator.clipboard.writeText = async text => { copied = text; copyCount++; };
    settings.screenShareTelemetryEnabled = true;
    settings.screenShareTelemetryMode = 'complete';
    stage.telemetry.applyOverlays();
    check(getComputedStyle(copyButton).display !== 'none', 'Enabling telemetry exposes the actual copy button');
    enter(copyButton);
    check(animations(copyButton).length === 1, 'Visible diagnostics controls reuse stage hover feedback');
    leave(copyButton);
    for (let sample = 0; sample < 25; sample++) await stage.telemetry.refresh();
    check(stage.telemetry.history.get(diagnosticTile.key).length === 20, 'Video diagnostics history is bounded');
    const focusedBeforeCopy = [...stage.focusedTileKeys];
    copyButton.click();
    await delay();
    const report = JSON.parse(copied);
    check(report.schemaVersion === 1 && report.history.length === 20 && report.kind === 'receiver',
      'Actual stage button copies normalized diagnostics and recent history');
    check(JSON.stringify(stage.focusedTileKeys) === JSON.stringify(focusedBeforeCopy), 'Copy does not change video focus');

    let release;
    stage.telemetry.collect = () => new Promise(resolve => { release = resolve; });
    const pending = stage.telemetry.refresh();
    settings.screenShareTelemetryEnabled = false;
    appEvents.emit('settings.updated');
    check(stage.telemetry.history.size === 0 && stage.telemetry.snapshots.size === 0
      && stage.telemetry.endpoints.size === 0 && stage.telemetry.interval === null,
    'Disabling diagnostics clears samples, targets and timers');
    release(structuredClone(fakeSnapshot));
    await pending;
    check(stage.telemetry.snapshots.size === 0 && stage.telemetry.history.size === 0,
      'A delayed read cannot repopulate diagnostics after they are disabled');
    check(getComputedStyle(copyButton).display === 'none', 'Disabled diagnostic buttons remain hidden despite their flex styling');
    const retainedVideo = button('video.stage-video-element');
    stage.renderParticipants();
    check(button('.stage-diagnostics-btn') === copyButton && button('video.stage-video-element') === retainedVideo,
      'Metadata-only participant updates retain the diagnostic button and video');
    settings.screenShareTelemetryEnabled = true;
    stage.telemetry.applyOverlays();
    stage.telemetry.collect = async () => structuredClone(fakeSnapshot);
    await stage.telemetry.refresh();
    const retainedCopies = copyCount;
    copyButton.click();
    await delay();
    check(copyCount === retainedCopies + 1, 'A retained diagnostic button keeps exactly one working copy listener');

    stage.setFocusedTiles([diagnosticTile.key]);
    check(!copyButton.isConnected && !retainedVideo.isConnected,
      'A real focus-layout change must replace the previous diagnostic button and video');
    document.body.append(copyButton);
    const copiedBefore = copyCount;
    copyButton.click();
    await delay();
    check(copyCount === copiedBefore && !document.querySelector('.dialog-card'),
      'Layout replacement removes diagnostic click listeners even if the old button stays connected');
    copyButton.remove();
    stage.setFocusedTiles(focusedBeforeCopy);
  } finally {
    diagnosticParticipant.remoteStream = originalCameraStream;
    diagnosticStream.getTracks().forEach(track => track.stop());
    navigator.clipboard.writeText = originalClipboard;
    stage.telemetry.collect = originalCollect;
    stage.getTelemetryTiles = originalTiles;
    settings.screenShareTelemetryEnabled = false;
    settings.screenShareTelemetryMode = originalTelemetryMode;
    stage.telemetry.stop();
    stage.telemetry.applyOverlays();
  }

  window.stageSmoke = {
    keyboardTarget() {
      button('#stage-btn-mic').focus();
    },
    async keyboardFocused() {
      const control = button('#stage-btn-deafen');
      for (let attempt = 0; attempt < 100 && document.activeElement !== control; attempt++) await delay(20);
      check(document.activeElement === control && control.matches(':focus-visible'), 'Native Tab reaches stage controls');
      check(animations(control).length === 1, 'Keyboard focus receives semantic stage motion');
      control.blur();
      check(animations(control).length === 0, 'Keyboard blur cancels motion');
    },
    async shareAndWatch() {
      voice.isCameraOn = true;
      overlayActive = true;
      voice.screenAudioShareIds = ['local-share'];
      voice.addScreenShare('local-share');
      await delay();
      await finishAnimations(['#stage-btn-camera', '#stage-btn-screen', '#stage-btn-overlay']
        .flatMap(selector => animations(button(selector))));
      check(!button('#stage-btn-stop-share').hidden
        && button('#btn-stage-quick-stop'), 'Sharing exposes both real stop actions');
      check(!button('.screen-audio-badge').hidden, 'Active screen audio badge is retained');
      check(motionCount() === 0, 'Only changed existing controls receive broadcasting feedback, not new stop buttons');
      const watch = button('.stage-watch-btn');
      watch.click();
      await finishAnimations(glyph(watch)?.getAnimations() ?? []);
      check(!!button('.stage-focused-main .stage-volume-btn')
        && !!button('.stage-mini-card .stage-watch-btn'), 'Watching binds focused controls and remaining mini-card actions');
      check(motionCount() === 0, 'New participant and banner buttons do not autoplay: ' + JSON.stringify(
        buttons().filter(control => animations(control).length).map(control => ({
          id: control.id, classes: control.className, hovered: control.matches(':hover'),
          focused: control.matches(':focus-visible'),
          animations: animations(control).map(animation => ({ state: animation.playState, time: animation.currentTime })),
        }))));
    },
    async normal() {
      for (const selector of ['#stage-btn-camera', '#stage-btn-screen', '#stage-btn-overlay']) {
        const control = button(selector);
        const icon = glyph(control);
        enter(control);
        const hover = animations(control)[0];
        const decoration = control.querySelector('.control-motion-decoration');
        appEvents.emit('voice.state_updated');
        appEvents.emit('overlay.state_changed');
        await delay();
        check(glyph(control) === icon && animations(control)[0] === hover
          && control.querySelector('.control-motion-decoration') === decoration,
        `${selector}: unchanged state preserves the glyph and live hover`);
        leave(control);
      }
      const screen = button('#stage-btn-screen');
      const badge = screen.querySelector('.screen-audio-badge');
      const badgeBounds = rect(badge);
      enter(screen);
      check(!!screen.querySelector('[data-stop]') && !screen.querySelector('[data-arrow]'),
        'Active stage screen motion uses a stop symbol, never a start-share arrow');
      check(rect(badge) === badgeBounds && badge.getAnimations().length === 0,
        'Screen-audio status badge stays stationary');
      leave(screen);
      enter(button('#stage-btn-camera'));
      check(glyph(button('#stage-btn-camera')).textContent === 'videocam_off'
        && getComputedStyle(glyph(button('#stage-btn-camera'))).opacity === '1',
      'Camera artwork preserves the visible stop-camera symbol');

      for (const [flag, selector] of [['serverMuted', '#stage-btn-mic'], ['serverDeafened', '#stage-btn-deafen']]) {
        voice[flag] = true;
        server.updateVoiceRestrictions(server.currentUser.id, voice);
        appEvents.emit('voice.state_updated');
        await delay();
        const control = button(selector);
        enter(control);
        check(!control.querySelector('[data-audio-block]').hidden
          && getComputedStyle(glyph(control)).opacity === '1', `${flag}: hover keeps the administrative restriction visible`);
        voice[flag] = false;
        server.updateVoiceRestrictions(server.currentUser.id, voice);
        appEvents.emit('voice.state_updated');
        await delay();
      }
      for (const [selector, flag] of [['#stage-btn-mic', 'isMuted'], ['#stage-btn-deafen', 'isDeafened']]) {
        const before = voice[flag];
        button(selector).click();
        await delay();
        check(voice[flag] !== before && animations(button(selector)).length === 1,
          `${selector}: real toggle still works with a single feedback animation`);
        button(selector).click();
        await delay();
      }
      for (const [selector, action] of [
        ['#stage-btn-camera', 'camera'], ['#stage-btn-screen', 'picker'], ['#stage-btn-overlay', 'overlay'],
        ['#stage-btn-soundboard', 'soundboard'], ['#stage-btn-leave', 'leave'],
        ['#stage-btn-stop-share', 'stop'], ['#btn-stage-quick-stop', 'stop'], ['.stage-fullscreen-btn', 'fullscreen'],
      ]) {
        const control = button(selector);
        const before = actions[action];
        const bounds = rect(control);
        enter(control);
        control.click();
        await delay();
        check(actions[action] === before + 1 && animations(control).length <= 1, `${selector}: dispatches the original action once`);
        check(rect(control) === bounds, `${selector}: clicking keeps the hit box stationary`);
      }
      const volume = button('.stage-volume-btn');
      volume.click();
      await delay();
      enter(volume);
      check(glyph(volume).textContent === 'volume_off' && volume.querySelector('[data-mute]')
        && !volume.querySelector('[data-wave-inner]'), 'Muted screen audio animates a mute cross, never sound waves');
      check(!!button('.stage-focused-main'), 'Volume and fullscreen actions do not toggle tile focus');
      volume.click();
      await delay();
      enter(volume);
      check(!!volume.querySelector('[data-wave-inner]'), 'Unmuting restores animated sound waves');

      const camera = button('#stage-btn-camera');
      camera.disabled = true;
      await delay();
      enter(camera);
      check(animations(camera).length === 0 && !camera.querySelector('.control-motion-decoration'),
        'Loading or disabled stage controls do not animate');
      camera.disabled = false;
      const stop = button('#stage-btn-stop-share');
      enter(stop);
      voice.isCameraOn = false;
      voice.setScreenSharing(false);
      await delay();
      check(animations(stop).length === 0 && !stop.querySelector('.control-motion-decoration'),
        'Hiding the stop button cancels its motion');
      check(!button('#stage-broadcast-banner-wrapper:not([data-ui-closing]) #btn-stage-quick-stop'),
        'Broadcast banner is removed when sharing stops');
      check(getComputedStyle(badge).display === 'none', 'Screen-audio badge hides without replacing the main glyph');

      button('.stage-stopwatch-btn').click();
      await delay();
      check(!!button('.stage-watch-btn') && !button('.stage-volume-btn'), 'Stop watching restores the gated grid');
      button('.stage-watch-btn').click();
      await delay();
      for (let iteration = 0; iteration < 3; iteration++) {
        const oldCard = button('.stage-focused-main');
        const oldButton = oldCard.querySelector('.stage-volume-btn');
        enter(oldButton);
        const oldHover = animations(oldButton)[0];
        stage.renderParticipants();
        check(button('.stage-focused-main') === oldCard && animations(oldButton)[0] === oldHover
          && animations(oldButton).length === 1,
        'Metadata-only updates preserve participant cards and their single active animation');
        stage.setFocusedTiles([]);
        await delay();
        check(oldHover.playState === 'idle' && !oldButton.querySelector('.control-motion-decoration'),
          'Replacing participant cards cancels their animations');
        document.body.append(oldCard);
        enter(oldButton);
        oldButton.classList.toggle('active');
        await delay();
        check(animations(oldButton).length === 0, 'Removed card listeners and observers stay detached on connected DOM');
        oldCard.remove();
        stage.setFocusedTiles([oldCard.dataset.tileKey]);
        await delay();
        enter(button('.stage-volume-btn'));
        check(animations(button('.stage-volume-btn')).length === 1, 'Replacement cards bind exactly once');
      }
      for (const control of buttons().filter(control => control.checkVisibility())) {
        enter(control);
        const animation = animations(control)[0];
        check(animation && animation.effect.getTiming().iterations === 1
          && animation.effect.getTiming().duration > 480,
        `Every visible stage control has a finite, semantic hover: ${control.id || control.className}`);
      }
      await finishAnimations(buttons().flatMap(control => animations(control)));
      check(motionCount() === 0 && !root.querySelector('.control-motion-decoration'), 'All stage hovers finish and remove artwork');
      for (const selector of ['#stage-btn-overlay', '.stage-volume-btn']) {
        const control = button(selector);
        enter(control);
        animations(control)[0].pause();
      }
    },
    async reduced() {
      await finishAnimations(buttons().flatMap(animations));
      check(matchMedia('(prefers-reduced-motion: reduce)').matches && motionCount() === 0,
        'Runtime reduced motion cancels stage and participant animations');
      check(!root.querySelector('.control-motion-decoration'), 'Reduced motion removes stage artwork');
      for (const control of buttons()) {
        enter(control);
        control.focus();
        control.classList.toggle('active');
        await delay();
        check(animations(control).length === 0 && getComputedStyle(control).transitionDuration === '0s',
          'Reduced motion suppresses stage hover, focus, state and CSS feedback');
        control.blur();
      }
      button('#stage-btn-overlay').click();
      await delay();
      check(motionCount() === 0 && actions.overlay === 2, 'Reduced motion preserves actions without click animation');
    },
    async cleanup() {
      for (const [prototype, name, original] of originalInsertions) prototype[name] = original;
      check(root.querySelectorAll('video.stage-video-element').length >= 2 && windowlessVideos.length === 0,
        'Stage videos are created in the page document, never adopted from a template: ' + JSON.stringify(windowlessVideos));
      await finishAnimations(buttons().flatMap(animations));
      check(!matchMedia('(prefers-reduced-motion: reduce)').matches && motionCount() === 0,
        'Re-enabling motion does not autoplay the stage');
      for (let iteration = 0; iteration < 3; iteration++) {
        const oldStage = button('.voice-stage-container');
        const oldButton = button('#stage-btn-overlay');
        enter(oldButton);
        stage.render();
        check(animations(oldButton).length === 0, 'Stage re-render cancels old motion synchronously');
        document.body.append(oldStage);
        enter(oldButton);
        oldButton.classList.toggle('active');
        await delay();
        check(animations(oldButton).length === 0, 'Stage re-render removes old listeners and observer');
        oldStage.remove();
        enter(button('#stage-btn-overlay'));
        check(animations(button('#stage-btn-overlay')).length === 1, 'Stage re-render binds one fresh motion controller');
      }
      const control = button('#stage-btn-overlay');
      stage.destroy();
      check(animations(control).length === 0 && !root.querySelector('.control-motion-decoration'),
        'Destroy cancels all stage artwork');
      enter(control);
      control.classList.toggle('active');
      await delay();
      check(animations(control).length === 0, 'Destroy removes motion listeners and state observer');
      offPicker();
      overlayBridgeService.isActive = originalOverlayActive;
      overlayConfigModal.open = originalOverlayOpen;
      soundboardModal.open = originalSoundboardOpen;
      voice.setChannel(null);
      sessionManager.remove(session.key);
      return checks;
    },
  };
}
