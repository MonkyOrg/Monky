const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const clientRoot = path.resolve(__dirname, '..');
const releaseNotesOnly = process.argv.includes('--release-notes');
const qualitySettingsOnly = process.argv.includes('--quality-settings');
const screenStageOnly = process.argv.includes('--screen-stage');
const screenAudienceOnly = process.argv.includes('--screen-audience');
const overlayWindowOnly = process.argv.includes('--overlay-window');
const displayPlacementOnly = process.argv.includes('--verify-display-placement');
const navigationOnly = process.argv.includes('--navigation-only');
if ([releaseNotesOnly, qualitySettingsOnly, screenStageOnly, screenAudienceOnly, overlayWindowOnly, displayPlacementOnly, navigationOnly].filter(Boolean).length > 1)
  throw new Error('Choose one targeted UI smoke.');

if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `settings-navigation-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_SETTINGS_NAV_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', error => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', code => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow, screen } = require('electron');
  app.setPath('userData', process.env.MONKY_SETTINGS_NAV_PROFILE);
  if (qualitySettingsOnly || screenStageOnly || screenAudienceOnly || overlayWindowOnly || displayPlacementOnly) app.disableHardwareAcceleration();
  // Hosted Windows sessions can disable Chromium's scroll animator independently of matchMedia.
  app.commandLine.appendSwitch('enable-smooth-scrolling');
  app.on('window-all-closed', () => {});
  let vite;
  let window;
  let timeout;
  const finish = async code => {
    clearTimeout(timeout);
    if (window?.webContents.debugger.isAttached()) window.webContents.debugger.detach();
    if (window && !window.isDestroyed()) window.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    if (displayPlacementOnly) {
      timeout = setTimeout(() => { console.error('Hidden display verification timed out'); void finish(1); }, 20000);
      verifyHiddenDisplayPlacement({ app, BrowserWindow, screen });
      await finish(0);
      return;
    }
    const placement = navigationOnly
      ? null
      : require('./fixtures/testDisplay.cjs').installTestDisplay({ app, screen, BrowserWindow });
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'), logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{
        name: 'settings-navigation-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            // The overlay window's own sheet (#852), as overlay.html links it.
            if (request.url === '/__overlay_window__') {
              response.setHeader('Content-Type', 'text/html');
              response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/fonts.css"><link rel="stylesheet" href="/styles/overlay.css"></head><body></body></html>');
              return;
            }
            if (request.url !== '/__settings_navigation__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/fonts.css"><link rel="stylesheet" href="/styles/theme.css"><link rel="stylesheet" href="/styles/dropdowns.css"></head><body></body></html>');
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
    const options = {
      title: 'Monky settings UI smoke', show: false, width: 1100, height: 850, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    };
    window = placement ? placement.createWindow(options) : new BrowserWindow(options);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    timeout = setTimeout(() => { console.error('Settings navigation smoke timed out'); void finish(1); }, 90_000);
    await window.loadURL(`http://127.0.0.1:${address.port}/__settings_navigation__`);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    if (!qualitySettingsOnly && !screenStageOnly && !screenAudienceOnly && !overlayWindowOnly) {
      window.focus();
      window.webContents.focus();
    }
    const evaluate = code => window.webContents.executeJavaScript(code, true);
    if (overlayWindowOnly) {
      const { runOverlayWindowSmoke, runOverlayConfigPositionSmoke } = require('./overlayWindowSmoke.cjs');
      const { runOverlayParticipantSmoke } = require('./overlayParticipantSmoke.cjs');
      const { runOverlayLinkSmoke } = require('./overlayLinkSmoke.cjs');
      let checks = 0;
      const overlayPage = async () => {
        await window.loadURL(`http://127.0.0.1:${address.port}/__overlay_window__`);
        const selectors = await evaluate(`(async () => {
          await Promise.all([...document.querySelectorAll('link[rel=stylesheet]')].map(link => link.sheet
            ? null : new Promise(resolve => link.addEventListener('load', resolve, { once: true }))));
          const selectors = [];
          const visit = rules => {
            for (const rule of rules) {
              if (rule.selectorText) selectors.push(rule.selectorText);
              if (rule.styleSheet) visit(rule.styleSheet.cssRules);
              if (rule.cssRules) visit(rule.cssRules);
            }
          };
          for (const sheet of document.styleSheets) visit(sheet.cssRules);
          return selectors;
        })()`);
        // .titlebar and .btn belong only to the app's theme.css; the stage only to overlayStage.css.
        if (selectors.some(selector => /^\.(titlebar|btn)\b/.test(selector)) || !selectors.includes('.overlay-stage-root'))
          throw new Error('The overlay window must load its own sheet, never theme.css');
        checks++;
      };
      const settingsPage = () => window.loadURL(`http://127.0.0.1:${address.port}/__settings_navigation__`);
      for (const [width, height] of [[600, 400], [340, 240]]) {
        window.setContentSize(width, height);
        await overlayPage();
        checks += await evaluate(`(${runOverlayWindowSmoke.toString()})()`);
        checks += await evaluate(`(${runOverlayParticipantSmoke.toString()})()`);
        for (const state of ['Idle', 'Hover']) {
          await evaluate(`(async () => {
            document.body.classList.add('overlay-window-mode');
            document.body.innerHTML = '<div id="app">' + window.overlayWindow${state}Preview + '</div>';
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
          })()`);
          fs.writeFileSync(path.join(clientRoot, 'dist-test', `overlay-window-${state.toLowerCase()}-${width}.png`),
            (await window.webContents.capturePage()).toPNG());
        }
        // The configuration modal lives in the main window, under the app's sheet.
        await settingsPage();
        checks += await evaluate(`(${runOverlayConfigPositionSmoke.toString()})()`);
      }
      await overlayPage();
      checks += await evaluate(`(${runOverlayLinkSmoke.toString()})()`);
      console.log(`Overlay window: ${checks} checks passed, frame/resize/drag/controls, video link negotiation and frame cap`);
      await finish(0);
      return;
    }
    if (screenAudienceOnly) {
      const { runScreenAudienceSmoke } = require('./screenAudienceSmoke.cjs');
      // Give the hidden fixture DOM focus without focusing a desktop window.
      await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      let checks = 0;
      for (const [width, height] of [[1100, 850], [640, 440]]) {
        window.setContentSize(width, height);
        checks += await evaluate(`(${runScreenAudienceSmoke.toString()})()`);
        fs.writeFileSync(path.join(clientRoot, 'dist-test', `screen-audience-${width}.png`),
          (await window.webContents.capturePage()).toPNG());
        for (const [name, preview] of [['picker', 'modalOptionPickerPreview'], ['overlay', 'modalOptionOverlayPreview']]) {
          await evaluate(`(async () => {
            document.body.innerHTML = window.${preview};
            await document.fonts.ready;
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
          })()`);
          fs.writeFileSync(path.join(clientRoot, 'dist-test', `modal-options-${name}-${width}.png`),
            (await window.webContents.capturePage()).toPNG());
          window.webContents.focus();
          for (const id of name === 'picker' ? ['chk-preserve-aspect-ratio', 'chk-private-share']
            : ['overlay-aspect-ratio', 'overlay-hide-stage-cb', 'overlay-hide-inactive-cb']) {
            const checked = await evaluate(`(() => {
              const input = document.getElementById(${JSON.stringify(id)});
              input.scrollIntoView({ block: 'nearest' });
              input.focus();
              return input.checked;
            })()`);
            window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
            window.webContents.sendInputEvent({ type: 'char', keyCode: ' ' });
            window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
            const state = await evaluate(`(async () => {
              await new Promise(requestAnimationFrame);
              await new Promise(requestAnimationFrame);
              const input = document.getElementById(${JSON.stringify(id)});
              const result = { active: document.activeElement === input, checked: input.checked,
                documentFocused: document.hasFocus(), outline: getComputedStyle(input.nextElementSibling).outlineStyle };
              input.checked = ${checked};
              return result;
            })()`);
            if (!state.active || state.checked === checked || state.outline !== 'solid')
              throw new Error(`${id}: native Space must toggle once with visible focus: ${JSON.stringify(state)}`);
            checks++;
          }
        }
      }
      console.log(`Screen audience: ${checks} checks passed, 500 members/20 roles, software rendering only, no capture`);
      await finish(0);
      return;
    }
    if (screenStageOnly) {
      const { runScreenStageSmoke } = require('./screenStageSmoke.cjs');
      const { runScreenViewersSmoke } = require('./screenViewersSmoke.cjs');
      const { appEventHandlerSource } = require('./fixtures/screenSharingUiModel.cjs');
      const fallbackHandler = appEventHandlerSource('native_screen.capture_fallback');
      await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      let checks = 0;
      for (const [width, height] of [[1100, 850], [640, 440]]) {
        window.setContentSize(width, height);
        checks += await evaluate(`(${runScreenStageSmoke.toString()})(${JSON.stringify(fallbackHandler)})`);
        checks += await evaluate(`(${runScreenViewersSmoke.toString()})()`);
        await evaluate(`(async () => {
          const { ScreenViewersView } = await import('/views/ScreenViewersView.ts');
          document.body.innerHTML = '<div class="stage-viewers" data-publisher="retired-fixture" data-share="fixture"></div>';
          window.keyboardViewers = new ScreenViewersView(document.querySelector('.stage-viewers'));
        })()`);
        for (const keyCode of ['Return', 'Space']) {
          await evaluate(`document.querySelector('.stage-viewers-button').focus()`);
          window.webContents.focus();
          window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
          window.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Return' ? '\r' : ' ' });
          window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
          if (!await evaluate(`new Promise(resolve => requestAnimationFrame(() =>
            resolve(document.querySelector('.stage-viewers-popup').matches(':popover-open'))))`))
            throw new Error(`${keyCode} must open the viewer list`);
          window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
          window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
          if (!await evaluate(`new Promise(resolve => requestAnimationFrame(() =>
            resolve((document.querySelector('.stage-viewers-popup').hasAttribute('data-ui-closing')
              || !document.querySelector('.stage-viewers-popup').matches(':popover-open'))
              && document.activeElement.matches('.stage-viewers-button'))))`))
            throw new Error('Escape must close the viewer list and restore trigger focus');
          checks += 2;
        }
        await evaluate(`window.keyboardViewers.destroy(); delete window.keyboardViewers; document.body.innerHTML = ''`);
        checks += await runStageMenuMouseSmoke(window);
      }
      console.log(`Screen stage: ${checks} checks passed, software rendering only, no media capture`);
      await finish(0);
      return;
    }
    if (qualitySettingsOnly) {
      const { runQualitySettingsSmoke } = require('./qualitySettingsSmoke.cjs');
      let checks = 0;
      for (const [width, height] of [[1100, 850], [640, 440]]) {
        window.setContentSize(width, height);
        // macOS applies the new size asynchronously: run the pass only once the page has it, after a frame,
        // so surfaces placed from script (modal steps) were already told about the resize.
        for (let attempt = 0; attempt < 100 && !await evaluate(`innerWidth === ${width} && innerHeight === ${height}`); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        checks += await evaluate(`(${runQualitySettingsSmoke.toString()})()`);
      }
      console.log(`Quality settings: ${checks} checks passed, software rendering only, no media capture`);
      await finish(0);
      return;
    }
    if (releaseNotesOnly) {
      const repository = path.resolve(clientRoot, '..', '..');
      const { buildReleaseNotes } = await import(pathToFileURL(path.join(repository, 'scripts', 'generate-changelog.js')).href);
      const fragments = ['616-friendly-notes.json', '617-copy-version.json']
        .map(file => JSON.parse(fs.readFileSync(path.join(repository, 'release-notes', file), 'utf8')));
      const body = buildReleaseNotes(['feat: client notes (#616)\n\n#616: parse bilingual JSON in renderer'], {
        fragments, repo: 'MonkyOrg/Monky', prevTag: 'v8.3.6-beta', version: '8.3.7-beta',
      });
      const checks = await evaluate(`(${runReleaseNotesSmoke.toString()})(${JSON.stringify(body)}, ${JSON.stringify(fragments)})`);
      await runVersionCopyKeyboardSmoke(window);
      for (const language of ['pt-BR', 'en']) {
        await evaluate(`window.releaseNotesFixture.preview(${JSON.stringify(language)})`);
        fs.writeFileSync(path.join(clientRoot, 'dist-test', `release-notes-${language}.png`),
          (await window.webContents.capturePage()).toPNG());
      }
      await evaluate('window.releaseNotesFixture.cleanup()');
      console.log(`Release notes and version copy: ${checks} DOM checks plus native Enter/Space, hover and reduced-motion checks passed`);
      await finish(0);
      return;
    }
    const checks = await evaluate(`(${runSettingsNavigationSmoke.toString()})()`);
    console.log(`Settings navigation and emoji scrolling: ${checks} checks passed`);
    if (navigationOnly) {
      await finish(0);
      return;
    }
    for (const kind of ['app', 'server']) {
      await evaluate(`(() => {
        const preview = window.settingsPreviews.${kind};
        document.body.innerHTML = preview.markup;
        document.querySelector('.settings-content-body').scrollTop = preview.contentScroll;
        document.querySelector('.settings-sidebar').scrollTop = preview.sidebarScroll;
        return document.fonts.ready.then(() => new Promise(resolve => setTimeout(resolve, 200)));
      })()`);
      fs.writeFileSync(path.join(clientRoot, 'dist-test', `settings-sections-${kind}.png`), (await window.webContents.capturePage()).toPNG());
    }
    await evaluate(`document.body.replaceChildren(); import('/views/CodeBlockModal.ts').then(({codeBlockModal}) => {
      window.codeFixture = codeBlockModal;
      codeBlockModal.open({onSubmit: (language, code) => { window.codeSubmitted = {language, code}; }});
      document.querySelector('#code-body').value = 'const answer = 42;';
      document.querySelector('#code-body').dispatchEvent(new Event('input', {bubbles:true}));
    })`);
    const rect = () => evaluate(`(() => {
      const r = document.querySelector('.code-modal-card').getBoundingClientRect();
      const editor = document.querySelector('#code-body').getBoundingClientRect();
      return {left:r.left, top:r.top, right:r.right, bottom:r.bottom, width:r.width, height:r.height,
        editorWidth:editor.width, editorHeight:editor.height};
    })()`);
    const before = await rect();
    const point = { x: Math.floor(before.right - 3), y: Math.floor(before.bottom - 3) };
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    window.webContents.sendInputEvent({ type: 'mouseMove', x: point.x + 90, y: point.y + 55, modifiers: ['leftButtonDown'] });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: point.x + 90, y: point.y + 55 });
    await new Promise(resolve => setTimeout(resolve, 100));
    const after = await rect();
    if (!(after.width > before.width && after.height > before.height
      && after.editorWidth > before.editorWidth && after.editorHeight > before.editorHeight)) {
      throw new Error(`Native resize must enlarge the dialog and editor on both axes: ${JSON.stringify({before, after})}`);
    }
    await evaluate(`document.querySelector('.code-modal-card').style.cssText = 'width:4000px;height:4000px'`);
    const compactQuery = await evaluate(`import('/utils/viewport.ts').then(module => module.COMPACT_VIEWPORT_QUERY)`);
    for (const [width, height] of [[1100, 850], [560, 440]]) {
      window.setContentSize(width, height);
      await new Promise(resolve => setTimeout(resolve, 100));
      const bounds = await rect();
      const compact = await evaluate(`matchMedia(${JSON.stringify(compactQuery)}).matches`);
      const margin = compact ? 0 : 23;
      if (bounds.left < margin || bounds.top < margin || bounds.right > width - margin || bounds.bottom > height - margin
        || compact && bounds.width !== width) {
        throw new Error(`Resized code dialog must retain desktop margins or fill the compact viewport: ${JSON.stringify({width, height, bounds})}`);
      }
      if (!await evaluate(`document.querySelector('#code-body').value === 'const answer = 42;'`)) throw new Error('Resizing must preserve code');
    }
    fs.writeFileSync(path.join(clientRoot, 'dist-test', 'code-modal-resized.png'), (await window.webContents.capturePage()).toPNG());
    await evaluate(`document.querySelector('#form-code-block').requestSubmit()`);
    if (!await evaluate(`!document.querySelector('.code-modal-card') && window.codeSubmitted.code === 'const answer = 42;'`)) {
      throw new Error('Resizing must preserve form submission');
    }
    console.log('Code modal: native two-axis resize, viewport bounds and submission passed');
    await finish(0);
  }).catch(async error => { console.error(error); await finish(1); });
}

function verifyHiddenDisplayPlacement({ app, BrowserWindow, screen }) {
  const assert = require('node:assert/strict');
  const displayHelper = require('./fixtures/testDisplay.cjs');
  assert.equal(process.env.MONKY_TEST_DISPLAY ?? displayHelper.localDisplayPreference(), '2',
    'Hidden verification requires display 2 in the environment or local test-display.json.');
  const owned = new Set(), records = [];
  let proof, placement;
  const initial = (_event, window) => {
    owned.add(window);
    records.push({ pid: process.pid, windowId: window.id, title: window.getTitle(), bounds: window.getBounds(),
      visible: window.isVisible(), focused: window.isFocused(), beforeConstruction: proof });
  };
  const guardedConstructor = new Proxy(BrowserWindow, {
    construct(target, [options]) {
      assert.equal(options.show, false, 'The real native constructor must never receive a visible-window request.');
      assert.equal(options.center, false);
      assert.equal(proof?.phase, 'before-construction');
      assert.deepEqual({ x: options.x, y: options.y, width: options.width, height: options.height }, proof.bounds);
      return Reflect.construct(target, [options], target);
    },
  });
  // Observe the native constructor's bounds before the helper's event guards can move anything.
  app.prependListener('browser-window-created', initial);
  try {
    placement = displayHelper.installTestDisplay({ app, screen, BrowserWindow: guardedConstructor }, {
      log: line => {
        console.log(line);
        const record = JSON.parse(line.slice('[TestDisplay] '.length));
        if (record.phase === 'before-construction') proof = record;
      },
    });
    const verify = window => {
      const record = records.find(item => item.windowId === window.id);
      assert.ok(record);
      assert.equal(record.beforeConstruction.deviceName, '\\\\.\\DISPLAY2');
      assert.deepEqual(record.bounds, record.beforeConstruction.bounds,
        'Initial native bounds must be correct before browser-window-created repositioning.');
      assert.equal(record.visible, false);
      assert.equal(record.focused, false);
      assert.equal(window.isVisible(), false);
      assert.equal(window.isFocused(), false);
      assert.deepEqual(window.getContentSize(), [record.bounds.width, record.bounds.height]);
      console.log(`[TestDisplayInitialBounds] ${JSON.stringify(record)}`);
    };
    const options = { show: false, frame: false, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } };
    const source = placement.createWindow({ ...options, title: 'Monky hidden 480p source placement', width: 640, height: 480 });
    verify(source);
    placement.interceptElectronImports();
    const { BrowserWindow: ImportedWindow } = require('electron');
    const receiver = new ImportedWindow({ ...options, title: 'Monky hidden 720p receiver placement', width: 1280, height: 720 });
    verify(receiver);
    source.destroy();
    const reopened = new ImportedWindow({ ...options, title: 'Monky hidden 480p reopened placement', width: 640, height: 480 });
    verify(reopened);
    const count = records.length;
    assert.throws(() => new ImportedWindow({ ...options, width: 3840, height: 2160 }), /does not fit/);
    assert.equal(records.length, count, 'An oversized request must fail before native construction.');
    console.log(`Hidden display verification: ${records.length} native constructors verified before show; no visible windows, focus, media or Vite.`);
  } finally {
    placement?.dispose();
    app.removeListener('browser-window-created', initial);
    for (const window of owned) if (!window.isDestroyed()) window.destroy();
  }
}

/**
 * Real mouse input on a stage card's options and audience badge: a click on a
 * row moves focus off the switch, which once closed the menu before the switch
 * could change, and a pointer merely passing over the badge must not open it.
 */
async function runStageMenuMouseSmoke(window) {
  window.focus();
  window.webContents.focus();
  const evaluate = code => window.webContents.executeJavaScript(code, true);
  const settle = () => evaluate(`Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => null)))
    .then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))`);
  const click = async selector => {
    const point = await evaluate(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
    })()`);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
    window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
    await settle();
  };
  const state = () => evaluate(`({
    open: document.querySelector('.stage-card-menu-button').getAttribute('aria-expanded') === 'true'
      && !document.querySelector('.stage-card-menu').hasAttribute('data-ui-closing'),
    enabled: window.stageMenuFixture.settings.screenShareTelemetryEnabled,
    checked: document.querySelector('.stage-telemetry-toggle').checked,
    viewers: document.querySelector('.stage-viewers-popup').matches(':popover-open')
      && !document.querySelector('.stage-viewers-popup').hasAttribute('data-ui-closing'),
  })`);
  let checks = 0;
  const expect = async (want, message) => {
    const got = await state();
    for (const [key, value] of Object.entries(want)) {
      if (got[key] !== value) throw new Error(`${message}: ${JSON.stringify(got)}`);
    }
    checks++;
  };
  await evaluate(`(async () => {
    const { renderStageCardMenu, renderTelemetryMenuItem, StageCardMenu } = await import('/views/stage/StageCardMenu.ts');
    const { ScreenViewersView } = await import('/views/ScreenViewersView.ts');
    const { settingsStore } = await import('/stores/settingsStore.ts');
    settingsStore.screenShareTelemetryEnabled = false;
    document.body.innerHTML = '<div style="position:fixed;right:40px;bottom:40px">'
      + renderStageCardMenu('fixture-menu', [renderTelemetryMenuItem('fixture-telemetry')]) + '</div>'
      + '<div style="position:fixed;left:40px;top:40px;width:300px;height:80px">'
      + '<div class="stage-viewers" data-publisher="mouse-fixture" data-share="fixture"></div></div>';
    window.stageMenuFixture = {
      settings: settingsStore,
      menu: new StageCardMenu(document.querySelector('.stage-card-menu-wrapper')),
      viewers: new ScreenViewersView(document.querySelector('.stage-viewers')),
    };
  })()`);
  await settle();
  await click('.stage-card-menu-button');
  await expect({ open: true, enabled: false }, 'The gear opens the card options');
  await click('.stage-card-menu-switch .toggle-switch');
  await expect({ open: true, enabled: true, checked: true }, 'Clicking the switch turns telemetry on and keeps the menu open');
  await click('.stage-card-menu-switch .stage-card-menu-label');
  await expect({ open: true, enabled: false, checked: false }, 'Clicking anywhere on the row turns telemetry back off');
  await click('.stage-viewers-button');
  await expect({ open: false }, 'Clicking elsewhere closes the card options');
  await evaluate(`document.querySelector('.stage-viewers-popup').matches(':popover-open') && document.querySelector('.stage-viewers-button').click()`);
  await settle();
  window.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 3 });
  await settle();
  const badge = await evaluate(`(() => {
    const rect = document.querySelector('.stage-viewers-button').getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  window.webContents.sendInputEvent({ type: 'mouseMove', ...badge });
  await new Promise(resolve => setTimeout(resolve, 250));
  await settle();
  await expect({ viewers: false }, 'A pointer passing over the audience badge does not open its list');
  await click('.stage-viewers-button');
  await expect({ viewers: true }, 'Clicking the audience badge opens its list');
  await evaluate(`window.stageMenuFixture.menu.destroy(); window.stageMenuFixture.viewers.destroy();
    window.stageMenuFixture.settings.screenShareTelemetryEnabled = false; delete window.stageMenuFixture; document.body.innerHTML = ''`);
  return checks;
}

async function runVersionCopyKeyboardSmoke(window) {
  window.focus();
  window.webContents.focus();
  const evaluate = code => window.webContents.executeJavaScript(code, true);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (const surface of ['about', 'changelog']) {
    const { selector } = await evaluate(`window.releaseNotesFixture.activate(${JSON.stringify(surface)})`);
    for (const keyCode of ['Return', 'Space']) {
      const before = await evaluate('window.releaseNotesFixture.copies().length');
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      window.webContents.sendInputEvent({ type: 'char', keyCode: keyCode === 'Return' ? '\r' : ' ' });
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode });
      await wait(60);
      const copied = await evaluate('window.releaseNotesFixture.copies()');
      if (copied.length !== before + 1 || copied.at(-1) !== 'v8.3.7-beta') {
        const focus = await evaluate(`({
          focused: document.activeElement?.outerHTML,
          documentFocused: document.hasFocus(),
          versionDisabled: document.querySelector(${JSON.stringify(selector)})?.disabled
        })`);
        throw new Error(`${surface}/${keyCode}: native keyboard activation must copy exactly the displayed version once: ${JSON.stringify({ before, copied, focus })}`);
      }
      if (!await evaluate(`document.querySelector('.chat-copy-toast:not([data-ui-closing]) .chat-copy-toast-label')?.textContent === 'Versão copiada!'`)) {
        throw new Error(`${surface}/${keyCode}: keyboard copy must use the shared toast`);
      }
    }
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).blur()`);
    window.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 3 });
    // Compare settled colours: slow runners can render the 140ms transition several frames late.
    const settledBackground = hover => evaluate(`(async () => {
      const button = document.querySelector(${JSON.stringify(selector)});
      const deadline = performance.now() + 3000;
      while (performance.now() < deadline) {
        if (button.matches(':hover') === ${hover} && button.getAnimations().length === 0) return getComputedStyle(button).backgroundColor;
        await new Promise(resolve => setTimeout(resolve, 16));
      }
      return { hover: button.matches(':hover'), animations: button.getAnimations().length };
    })()`);
    const initial = await settledBackground(false);
    if (typeof initial !== 'string') throw new Error(`${surface}: version text did not settle without hover: ${JSON.stringify(initial)}`);
    const point = await evaluate(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2)};
    })()`);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    const hovered = await settledBackground(true);
    if (typeof hovered !== 'string') throw new Error(`${surface}: version text did not settle under hover: ${JSON.stringify(hovered)}`);
    if (hovered === initial) throw new Error(`${surface}: version text must have a subtle hover affordance`);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    // A non-activating key changes input modality without racing Tab's focus move.
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Right' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Right' });
    let focused;
    for (let attempt = 0; attempt < 40; attempt++) {
      focused = await evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        return { active: document.activeElement === button, visible: button.matches(':focus-visible'),
          outline: getComputedStyle(button).outlineWidth, documentFocused: document.hasFocus() };
      })()`);
      if (focused.active && focused.visible && focused.outline === '2px') break;
      await wait(50);
    }
    if (!focused.active || !focused.visible || focused.outline !== '2px') {
      throw new Error(`${surface}: version copy needs a visible keyboard focus indicator: ${JSON.stringify(focused)}`);
    }
  }
  try {
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    if (!await evaluate(`getComputedStyle(document.querySelector('#changelog-version')).transitionDuration === '0s'`)) {
      throw new Error('Version hover must respect reduced motion');
    }
  } finally {
    await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
  }
}

async function runReleaseNotesSmoke(generatedBody, fragments) {
  const [{ AboutTab }, { ChangelogModal, changelogModal }, { updateService }, { appEvents }, language] = await Promise.all([
    import('/views/settings/tabs/AboutTab.ts'), import('/views/ChangelogModal.ts'),
    import('/core/UpdateService.ts'), import('/core/EventBus.ts'), import('/i18n/index.ts'),
  ]);
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const wait = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const originalApi = window.api;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalLanguage = language.getLanguage();
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  const copies = [];
  const requests = [];
  const opened = [];
  const version = '8.3.7-beta';
  const friendlyResult = { ok: true, version, body: generatedBody, url: 'https://example.com/not-the-release' };
  let clipboardWork = async () => {};
  let notesWork = async () => friendlyResult;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async text => { copies.push(text); await clipboardWork(); } },
  });
  window.api = {
    getAppVersion: async () => version,
    getReleaseNotes: async tag => { requests.push(tag); return notesWork(); },
    openExternal: async url => { opened.push(url); return { success: true }; },
  };
  language.setLanguage('pt-BR');
  const about = new AboutTab();
  const modal = new ChangelogModal();
  const baselineListeners = appEvents.listeners.get('i18n.language_changed')?.size ?? 0;
  let root;
  const mountAbout = () => {
    about.cleanup();
    root?.remove();
    root = document.createElement('main');
    root.style.cssText = 'padding:24px;max-height:100vh;overflow:auto;width:680px;';
    root.innerHTML = about.renderHtml();
    document.body.append(root);
    about.attachEvents(root);
    return root.querySelector('#settings-app-version');
  };
  const cleanup = () => {
    modal.close();
    changelogModal.close();
    updateService.dismiss();
    about.cleanup();
    root?.remove();
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete navigator.clipboard;
    window.api = originalApi;
    language.setLanguage(originalLanguage);
    console.warn = originalWarn;
    delete window.releaseNotesFixture;
  };
  try {
    for (const locale of ['pt-BR', 'en']) {
      language.setLanguage(locale);
      mountAbout();
      const section = root.querySelector('[data-settings-section="license"]');
      check(section && section.dataset.settingsLabel === language.t('settings.licenseSection') &&
        section.textContent.includes(language.t('settings.licenseDescription')),
      'The license section and no-warranty/redistribution notice follow the selected app language');
      const details = section.querySelector('details'), fullLicense = details.querySelector('pre');
      check(fullLicense.textContent.includes('GNU GENERAL PUBLIC LICENSE') &&
        fullLicense.textContent.includes('17. Interpretation of Sections 15 and 16.') &&
        fullLicense.textContent.length > 30_000 && fullLicense.tabIndex === 0 &&
        fullLicense.getAttribute('aria-label') === language.t('settings.licenseSection'),
      'The complete GPL is available offline, escaped as text and keyboard-focusable');
      details.querySelector('summary').click();
      check(details.open && !requests.length, 'License disclosure opens without fetching release notes or network content');
      details.querySelector('summary').click();
      check(!details.open, 'The native accessible license disclosure closes again');
      const sourceButton = section.querySelector('#btn-source-code');
      check(sourceButton.textContent === language.t('settings.sourceCode'), 'Source link text is localized');
      about.attachEvents(root);
      about.attachEvents(root);
      const before = opened.length;
      sourceButton.click();
      await wait();
      check(opened.length === before + 1 && opened.at(-1) === 'https://github.com/MonkyOrg/Monky',
        'Rebinding adds only one source-code navigation handler');
      about.cleanup();
      sourceButton.click();
      await wait();
      check(opened.length === before + 1, 'Closing About removes the source-code listener');
    }
    language.setLanguage('pt-BR');
    mountAbout();
    const sourceButton = root.querySelector('#btn-source-code');
    // Links that do not open are explained in the shared alert toast (#490), never retried in a window the app denies.
    const linkFailure = () => document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])');
    const dismissLinkFailure = () => linkFailure()?.querySelector('.chat-copy-toast-close').click();
    const windowOpen = window.open;
    let windowOpens = 0;
    window.open = () => { windowOpens++; return null; };
    window.api.openExternal = async () => ({ success: false });
    sourceButton.click();
    await wait();
    check(linkFailure()?.getAttribute('role') === 'alert' && linkFailure().textContent.includes(language.t('settings.sourceCodeOpenFailed'))
      && !root.querySelector('[role="alert"]'),
    'Source navigation failure is explained in the alert toast, without a silent browser fallback');
    dismissLinkFailure();
    let refusedUrl = '';
    window.api.openExternal = async url => { refusedUrl = url; return { success: false }; };
    root.querySelector('#btn-report-bug').click();
    await wait();
    check(refusedUrl && linkFailure()?.textContent.includes(language.t('settings.linkOpenFailed', { url: refusedUrl }))
      && windowOpens === 0, 'A community link that does not open is explained too, instead of a denied window.open');
    dismissLinkFailure();
    window.open = windowOpen;
    const delayedSource = deferred();
    window.api.openExternal = () => delayedSource.promise;
    sourceButton.click();
    about.cleanup();
    delayedSource.reject(new Error('Late source navigation failure'));
    await wait();
    check(!root.querySelector('[role="alert"]') && linkFailure()?.textContent.includes(language.t('settings.sourceCodeOpenFailed')),
      'A late navigation failure leaves the closed About tab untouched and is still explained');
    dismissLinkFailure();
    window.api.openExternal = async url => { opened.push(url); return { success: true }; };
    let button = mountAbout();
    check(button.tagName === 'BUTTON' && button.type === 'button' && button.disabled && button.textContent === '…',
      'About/Updates version is a non-submitting button, disabled until loaded');
    const versionPending = deferred();
    window.api.getAppVersion = () => versionPending.promise;
    const loadingVersion = about.loadAppVersion(root);
    button.click();
    check(!copies.length, 'Loading placeholder cannot be copied');
    versionPending.resolve(version);
    await loadingVersion;
    check(button.textContent === `v${version}` && !button.disabled &&
      button.getAttribute('aria-label') === language.t('versionCopy.copy', { version: `v${version}` }),
    'Version display is preserved and has an accessible copy label');

    const pendingCopy = deferred();
    clipboardWork = () => pendingCopy.promise;
    button.click();
    await wait();
    check(copies.at(-1) === `v${version}` && !document.querySelector('.chat-copy-toast:not([data-ui-closing])'),
      'Clipboard gets the displayed text, without a premature success toast');
    pendingCopy.resolve();
    await wait();
    check(document.querySelector('.chat-copy-toast:not([data-ui-closing])')?.getAttribute('role') === 'status' &&
      document.querySelector('.chat-copy-toast:not([data-ui-closing]) .chat-copy-toast-label')?.textContent === language.t('versionCopy.copied') &&
      document.querySelector('.chat-copy-toast:not([data-ui-closing]) .material-symbols-outlined')?.textContent === 'check_circle',
    'Version copy reuses the exact message copy toast and live-region semantics');
    clipboardWork = async () => {};
    about.attachEvents(root);
    about.attachEvents(root);
    const beforeRebindCopy = copies.length;
    button.click();
    await wait();
    check(copies.length === beforeRebindCopy + 1 && document.querySelectorAll('.chat-copy-toast:not([data-ui-closing])').length === 1,
      'Rebinding does not duplicate clipboard calls or stack toasts');
    await wait(1650);
    check(!document.querySelector('.chat-copy-toast:not([data-ui-closing])'), 'Shared copy toast expires after 1600ms');

    const superseded = deferred();
    clipboardWork = () => superseded.promise;
    button.click();
    clipboardWork = async () => { throw new Error('Clipboard denied'); };
    button.click();
    await wait();
    const successToast = () => document.querySelector('.chat-copy-toast:not(.chat-copy-toast--danger):not([data-ui-closing])');
    check(!successToast() && linkFailure()?.getAttribute('role') === 'alert'
      && linkFailure().textContent.includes(language.t('versionCopy.failed')) && !document.querySelector('.modal-backdrop:not([data-ui-closing])'),
    'Clipboard rejection reports a localized error in the alert toast, never success');
    superseded.resolve();
    await wait();
    check(!successToast() && linkFailure(), 'An older clipboard completion cannot replace a newer failure with success');
    dismissLinkFailure();

    const closingCopy = deferred();
    clipboardWork = () => closingCopy.promise;
    button.click();
    about.cleanup();
    root.remove();
    closingCopy.resolve();
    await wait();
    check(!document.querySelector('.chat-copy-toast:not([data-ui-closing])'), 'Closing settings discards late clipboard confirmation');
    clipboardWork = async () => {};
    button = mountAbout();
    window.api.getAppVersion = async () => { throw new Error('No version bridge'); };
    await about.loadAppVersion(root);
    check(button.disabled && button.textContent === language.t('versionCopy.unavailable'), 'Version loading errors are visible and not copyable');
    const closingVersion = deferred();
    window.api.getAppVersion = () => closingVersion.promise;
    const staleVersion = about.loadAppVersion(root);
    about.cleanup();
    root.remove();
    closingVersion.resolve('99.9.9');
    await staleVersion;
    check(button.disabled, 'Late version loads cannot reactivate closed controls');

    window.api.getAppVersion = async () => version;
    button = mountAbout();
    await about.loadAppVersion(root);
    const openButton = root.querySelector('#btn-view-changelog');
    openButton.focus();
    openButton.click();
    await wait();
    check(changelogModal.isOpen() && requests.at(-1) === undefined, 'Settings manually reopens the installed-version notes through existing IPC');
    check(document.querySelector('#changelog-title').textContent === language.t('changelog.titleVersion', { version: `v${version}` }),
      'Release title retains the displayed version');
    const text = () => document.querySelector('.changelog-body').textContent;
    check(fragments.every(fragment => text().includes(fragment['pt-BR'])) && !/#\d+|renderer|JSON|Comparação completa/.test(text()),
      'Generated PT-BR prose is shown without technical body or issue references');
    check(document.querySelectorAll('.changelog-group').length === new Set(fragments.map(fragment => fragment.group)).size,
      'Only nonempty curated groups appear');
    const requestsBeforeLanguage = requests.length;
    language.setLanguage('en');
    check(fragments.every(fragment => text().includes(fragment.en) && !text().includes(fragment['pt-BR'])) &&
      document.querySelector('.changelog-group-title').textContent.includes("What's new") &&
      requests.length === requestsBeforeLanguage,
    'Changing app language updates both prose and headings without refetching or wrong-language fallback');
    const releaseVersion = document.querySelector('#changelog-version');
    releaseVersion.click();
    await wait();
    check(copies.at(-1) === `v${version}` && document.querySelector('.chat-copy-toast:not([data-ui-closing]) .chat-copy-toast-label').textContent === 'Version copied!',
      'Release-notes version copies with the same localized toast');
    document.querySelector('#changelog-github').click();
    await wait();
    check(opened.at(-1) === `https://github.com/MonkyOrg/Monky/releases/tag/v${version}`,
      'Technical details open the installed release, never a remote-supplied URL');
    changelogModal.close();
    check(document.activeElement === openButton, 'Closing release notes restores settings keyboard focus');

    const legacy = [
      '### Downloads', '- setup.exe', '### Changelog', '#### ✨ Novidades', '- #547: add IPC renderer parser',
      '#### 🐛 Correções', '- #1: mutate SDP', '- #2: fix ICE',
      '#### 🔧 Outros', '- refactor: internal service', '### More details', '- unrelated item',
    ].join('\n');
    notesWork = async () => ({ ok: true, version, body: legacy });
    await modal.open();
    check(text().includes(language.t('changelog.legacyIntro')) &&
      text().includes(language.tCount('changelog.legacy.correcoes', 2)) &&
      document.querySelectorAll('.changelog-group').length === 3 &&
      !/#547|SDP|ICE|refactor|setup.exe/.test(text()),
    'Legacy releases show honest localized group counts without pretending to translate technical prose');
    modal.close();

    for (const body of ['', '<!-- monky-client-notes:v1\n{broken}\n-->\n' + legacy]) {
      notesWork = async () => ({ ok: true, version, body });
      check(!await modal.open({ requireContent: true, celebrate: true }) && !modal.isOpen(),
        'Automatic update presentation falls back rather than opening empty or invalid notes');
      await modal.open();
      check(!/#547|SDP/.test(text()) && text().includes(language.t(body ? 'changelog.invalid' : 'changelog.noHighlights')),
        'Manual reopening explains missing or malformed friendly notes without a technical fallback dump');
      modal.close();
    }
    notesWork = async () => { throw new Error('offline'); };
    await modal.open({ tag: `v${version}` });
    check(text().includes(language.t('changelog.loadFailed')) && !document.querySelector('#changelog-retry').hidden,
      'Network errors are surfaced with a retry action');
    notesWork = async () => friendlyResult;
    document.querySelector('#changelog-retry').click();
    await wait();
    check(text().includes(fragments[0].en) && requests.at(-1) === `v${version}` && document.querySelector('#changelog-retry').hidden,
      'Retry fetches the same version and replaces the error with real notes');
    window.api.openExternal = async () => ({ success: false });
    document.querySelector('.chat-copy-toast')?.remove();
    document.querySelector('#changelog-github').click();
    await wait();
    const githubFailure = document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])');
    check(githubFailure?.getAttribute('role') === 'alert' && githubFailure.textContent.includes(language.t('changelog.openFailed'))
      && !document.querySelector('[data-el="link-error"]'),
    'Opening GitHub failures are explained in the alert toast, not silently retried in another browser path');
    window.api.openExternal = async url => { opened.push(url); return { success: true }; };
    githubFailure.querySelector('.chat-copy-toast-close').click();
    document.querySelector('#changelog-github').click();
    await wait();
    check(!document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])') && opened.at(-1)?.includes('github.com'),
      'A successful GitHub retry opens the page without another error');
    modal.close();

    const getNotes = window.api.getReleaseNotes;
    delete window.api.getReleaseNotes;
    await modal.open();
    check(text().includes(language.t('changelog.loadFailed')), 'A missing release-note bridge is surfaced on manual reopening');
    modal.close();
    window.api.getReleaseNotes = getNotes;

    const delayed = deferred();
    notesWork = () => delayed.promise;
    const stale = modal.open();
    check(document.querySelector('.changelog-body').getAttribute('aria-busy') === 'true', 'Manual loading state is announced');
    modal.close();
    notesWork = async () => friendlyResult;
    await modal.open();
    delayed.resolve({ ok: true, version: '99.9.9', body: legacy });
    check(await stale === false && document.querySelector('#changelog-version').textContent === `v${version}`,
      'Closed/reopened modals ignore late responses from the previous request');
    modal.close();
    const automatic = deferred();
    notesWork = () => automatic.promise;
    const beforeAutomatic = requests.length;
    const first = modal.open({ requireContent: true, celebrate: true });
    const second = modal.open({ requireContent: true, celebrate: true });
    check(requests.length === beforeAutomatic + 1 && !modal.isOpen(), 'Concurrent automatic opens share one fetch');
    modal.close();
    automatic.resolve(friendlyResult);
    check((await Promise.all([first, second])).every(shown => !shown) && !modal.isOpen(),
      'Closing during an automatic fetch never resurrects the modal');
    notesWork = async () => friendlyResult;

    const outcomes = [{ status: 'success', version, fromVersion: '8.3.6-beta' }, null];
    window.api.getUpdateOutcome = async () => outcomes.shift() ?? null;
    await updateService.reportLastInstall();
    check(changelogModal.isOpen() && document.querySelector('#changelog-title').textContent ===
      language.t('changelog.updatedTo', { version: `v${version}` }) && !document.querySelector('.update-banner'),
    'Successful updates keep the once-after-install celebratory presentation without a leftover banner');
    changelogModal.close();
    await updateService.reportLastInstall();
    check(!changelogModal.isOpen(), 'Consumed update outcomes do not present the notes again');
    check((appEvents.listeners.get('i18n.language_changed')?.size ?? 0) === baselineListeners,
      'Every modal close unsubscribes the language listener');
    check(warnings.length >= 4, 'Expected errors are logged for diagnostics');

    language.setLanguage('pt-BR');
    button = mountAbout();
    await about.loadAppVersion(root);
    window.releaseNotesFixture = {
      copies: () => copies.slice(),
      activate: async surface => {
        modal.close();
        if (surface === 'changelog') await modal.open();
        const selector = surface === 'about' ? '#settings-app-version' : '#changelog-version';
        document.querySelector(selector).focus();
        return { selector };
      },
      preview: async locale => {
        language.setLanguage(locale);
        await modal.open();
        document.activeElement?.blur();
        await document.fonts.ready;
        await wait(100);
      },
      cleanup,
    };
    return checks;
  } catch (error) {
    cleanup();
    throw error;
  }
}

async function runSettingsNavigationSmoke() {
  const [{ SettingsSectionNavigation }, { SettingsModal }, { ServerSettingsModal }, { EmojiPicker },
    { serverStore }, language, { EMOJI_CATALOG }] = await Promise.all([
    import('/views/settings/SettingsSectionNavigation.ts'), import('/views/SettingsModal.ts'),
    import('/views/ServerSettingsModal.ts'), import('/views/EmojiPicker.ts'),
    import('/stores/serverStore.ts'),
    import('/i18n/index.ts'), import('/@id/@monky/client-core'),
  ]);
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
  const settled = async predicate => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await wait(20);
    }
    throw new Error('Settings navigation did not settle before the timeout');
  };
  const originalMatchMedia = window.matchMedia;
  let reduced = false;
  const motionQueries = [];
  const setReduced = value => {
    reduced = value;
    motionQueries.forEach(query => query.dispatchEvent(new Event('change')));
  };
  window.matchMedia = query => {
    const result = originalMatchMedia.call(window, query);
    if (query === '(prefers-reduced-motion: reduce)') {
      Object.defineProperty(result, 'matches', { get: () => reduced });
      motionQueries.push(result);
    }
    return result;
  };
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  const section = id => `<section style="min-height:360px"><h3 data-settings-section="${id}" data-settings-label="Section ${id}">${id}</h3><input aria-label="${id}" value="preserved"></section>`;
  root.innerHTML = `<div class="modal-card settings-modal-card">
    <div class="settings-sidebar"><button class="settings-tab-btn active" data-tab="first">First</button><button class="settings-tab-btn" data-tab="second">Second</button></div>
    <div class="settings-main-container"><div class="settings-content-body" style="height:320px;flex:none;">
    <div class="settings-tab-panel" id="tab-panel-first">${section('one')}${section('two')}${section('three')}</div>
    <div class="settings-tab-panel" id="tab-panel-second" hidden>${section('other')}</div></div></div></div>`;
  document.body.append(root);
  const navigation = new SettingsSectionNavigation(root);
  const body = root.querySelector('.settings-content-body');
  const current = () => root.querySelector('.settings-section-nav[aria-hidden="false"] [aria-current="location"]')?.dataset.sectionTarget;
  const switchTab = tab => {
    root.querySelector('#tab-panel-first').hidden = tab !== 'first';
    root.querySelector('#tab-panel-second').hidden = tab !== 'second';
    navigation.setTab(tab);
  };
  let interruptedAnimations = [];
  const scrollCalls = [];
  const scrollTo = body.scrollTo;
  body.scrollTo = function (options) { scrollCalls.push(options); return scrollTo.call(this, options); };
  try {
    navigation.setTab('first');
    const firstMenu = root.querySelector('[data-tab="first"]').nextElementSibling;
    const secondMenu = root.querySelector('[data-tab="second"]').nextElementSibling;
    const entrance = firstMenu.getAnimations()[0];
    check(entrance?.playState === 'running', 'Opening a submenu starts its animation automatically');
    entrance.pause();
    entrance.currentTime = 80;
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(root.querySelectorAll('.settings-section-nav:not([hidden])').length === 1
      && root.querySelectorAll('.settings-section-link').length === 3, 'Only active tab expands its sections');
    check(firstMenu.getBoundingClientRect().height > 0
      && firstMenu.getBoundingClientRect().height < firstMenu.firstElementChild.getBoundingClientRect().height,
    'Opening a submenu shows intermediate expansion frames instead of jumping');
    entrance.play();
    await settled(() => firstMenu.getAnimations().length === 0);
    const expandedHeight = firstMenu.getBoundingClientRect().height;
    firstMenu.querySelector('button').focus();
    switchTab('second');
    const closingAnimation = firstMenu.getAnimations()[0];
    check(!firstMenu.hidden && firstMenu.inert && firstMenu.getAttribute('aria-hidden') === 'true'
      && root.querySelector('[data-tab="first"]').getAttribute('aria-expanded') === 'false'
      && document.activeElement === root.querySelector('[data-tab="second"]'),
    'Closing remains rendered for motion but immediately releases focus and hides its controls from accessibility');
    firstMenu.querySelector('button').focus();
    check(document.activeElement === root.querySelector('[data-tab="second"]'), 'Closing submenu links cannot receive keyboard focus');
    closingAnimation.pause();
    closingAnimation.currentTime = 80;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const closingHeight = firstMenu.getBoundingClientRect().height;
    check(closingHeight > 0 && closingHeight < expandedHeight, 'Closing a submenu progressively collapses its height');
    switchTab('first');
    check(closingAnimation.playState === 'idle'
      && Math.abs(firstMenu.getBoundingClientRect().height - closingHeight) < 1,
    'Rapid tab reversal resumes from the current height and cancels the obsolete collapse');
    await settled(() => firstMenu.getAnimations().length === 0 && secondMenu.getAnimations().length === 0);
    check(!firstMenu.hidden && !firstMenu.inert && secondMenu.hidden, 'A stale closing callback cannot hide a reopened submenu');
    navigation.setTab('first');
    check(!firstMenu.getAnimations().length, 'Selecting the already open tab does not replay its entrance');
    switchTab('second');
    await wait(40);
    setReduced(true);
    check(firstMenu.hidden && !secondMenu.hidden
      && !firstMenu.getAnimations().length && !secondMenu.getAnimations().length,
    'Enabling reduced motion immediately settles both expansion and collapse');
    switchTab('first');
    check(!firstMenu.hidden && secondMenu.hidden && !firstMenu.getAnimations().length
      && firstMenu.getBoundingClientRect().height === expandedHeight, 'Reduced motion changes tabs without animating their submenus');
    setReduced(false);
    check(current() === 'one', 'The initial visible section is selected');
    const outerScroll = document.scrollingElement.scrollTop;
    root.querySelector('[data-section-target="three"]').click();
    check(current() === 'three' && scrollCalls.at(-1).behavior === 'smooth', 'Section click selects destination and requests smooth scrolling');
    const destination = scrollCalls.at(-1).top;
    await settled(() => body.scrollTop > 0);
    check(body.scrollTop < destination, `Section navigation moves through intermediate scroll positions (${body.scrollTop}/${destination})`);
    await settled(() => Math.abs(body.scrollTop - destination) < 2);
    check(document.scrollingElement.scrollTop === outerScroll, 'Section navigation never moves the surrounding page');
    body.dispatchEvent(new WheelEvent('wheel'));
    const middle = root.querySelector('[data-settings-section="two"]');
    body.scrollTop += middle.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientTop - 16;
    await settled(() => current() === 'two');
    check(current() === 'two', 'Manual content scrolling updates the selected subsection');
    setReduced(true);
    root.querySelector('[data-section-target="one"]').click();
    check(scrollCalls.at(-1).behavior === 'instant' && Math.abs(body.scrollTop - scrollCalls.at(-1).top) < 1, 'Reduced motion skips scroll animation');
    const retained = root.querySelector('[data-section-target="two"]');
    retained.focus();
    check(document.activeElement === retained, 'The subsection is focused before its label changes');
    middle.dataset.settingsLabel = 'Updated section';
    await settled(() => root.querySelector('[data-section-target="two"]').textContent === 'Updated section');
    check(root.querySelector('[data-section-target="two"]').textContent === 'Updated section'
      && document.activeElement.dataset.sectionTarget === 'two', 'Dynamic labels update without dropping sidebar keyboard focus');
    middle.parentElement.hidden = true;
    await settled(() => !root.querySelector('[data-section-target="two"]'));
    check(!root.querySelector('[data-section-target="two"]'), 'Hidden conditional sections disappear from navigation');
    middle.parentElement.hidden = false;
    await settled(() => !!root.querySelector('[data-section-target="two"]'));
    check(!!root.querySelector('[data-section-target="two"]'), 'Revealing a section restores its navigation link');
    const oldHeading = root.querySelector('[data-settings-section="one"]');
    const replacement = oldHeading.cloneNode(true);
    replacement.removeAttribute('id');
    oldHeading.replaceWith(replacement);
    await settled(() => document.getElementById(root.querySelector('[data-section-target="one"]').getAttribute('aria-controls')) === replacement);
    check(document.getElementById(root.querySelector('[data-section-target="one"]').getAttribute('aria-controls')) === replacement,
      'Replacing tab content retargets links to the new DOM');
    switchTab('second');
    check(current() === 'other' && body.scrollTop === 0
      && root.querySelector('[data-tab="first"]').getAttribute('aria-expanded') === 'false', 'Switching tabs collapses the old submenu and resets content scroll');
    check(root.querySelector('#tab-panel-first input').value === 'preserved', 'Navigation never recreates or discards form controls');
    setReduced(false);
    switchTab('first');
    interruptedAnimations = [firstMenu, secondMenu].flatMap(menu => menu.getAnimations());
    check(interruptedAnimations.length === 2, 'Destroy is exercised while both submenu transitions are running');
  } finally {
    navigation.destroy();
  }
  root.querySelector('[data-settings-section="other"]').dataset.settingsLabel = 'After cleanup';
  await wait();
  check(!root.querySelector('.settings-section-nav')
    && !root.querySelector('[data-tab="first"]').hasAttribute('aria-expanded'), 'Destroy removes menus, observers and generated accessibility state');
  check(interruptedAnimations.every(animation => animation.playState === 'idle'), 'Destroy cancels submenu animations and their completion callbacks');
  root.remove();

  const anchor = document.createElement('button');
  document.body.append(anchor);
  const selected = [];
  const pickerOptions = { container: document.body, anchor, emojiOnly: true, floating: true, onSelectEmoji: emoji => selected.push(emoji) };
  const picker = new EmojiPicker(pickerOptions);
  let laterPicker = null;
  let safariPicker = null;
  try {
    setReduced(false);
    await picker.open();
    let pickerBody = document.querySelector('.emoji-picker-body');
    const drawn = cell => cell.textContent === cell.dataset.emoji;
    const catalogCells = () => [...pickerBody.querySelectorAll('[data-emoji-group]:not([data-emoji-group="recent"]) [data-emoji]')];
    const visibleCells = () => {
      const view = pickerBody.getBoundingClientRect();
      return [...pickerBody.querySelectorAll('[data-emoji]')].filter(cell => {
        const box = cell.getBoundingClientRect();
        return box.top >= view.top && box.bottom <= view.bottom;
      });
    };
    const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const catalogSize = EMOJI_CATALOG.reduce((total, group) => total + group.emojis.length, 0);
    const openedCells = catalogCells();
    check(openedCells.length === catalogSize && openedCells.every(cell => cell.getBoundingClientRect().height > 0),
      'Opening lays out every catalog cell, so the list height and category offsets are exact');
    check(openedCells.every(cell => !drawn(cell)) && visibleCells().length > 0
      && visibleCells().every(cell => getComputedStyle(cell, '::before').backgroundColor !== 'rgba(0, 0, 0, 0)'),
    'The first picker of a session appears at once, with placeholders, before rasterizing any emoji');
    await frames();
    check(visibleCells().length > 0 && visibleCells().every(drawn)
      && visibleCells().every(cell => getComputedStyle(cell, '::before').content === 'none')
      && !catalogCells().some(cell => cell.closest('[data-emoji-group="flags"]') && drawn(cell)),
    'Right after that frame it draws the visible glyphs, not the whole catalog');
    const originalScroll = pickerBody.scrollTo;
    const calls = [];
    pickerBody.scrollTo = function (options) { calls.push(options); return originalScroll.call(this, options); };
    document.querySelector('[data-goto-group="flags"]').click();
    check(calls.at(-1).behavior === 'smooth', 'Emoji categories use smooth scrolling inside the picker');
    await settled(() => pickerBody.scrollTop > 0);
    check(pickerBody.scrollTop > 0 && pickerBody.scrollTop < pickerBody.scrollHeight - pickerBody.clientHeight, 'Emoji category navigation animates instead of jumping');
    await settled(() => pickerBody.scrollTop >= calls[0].top - 2);
    await frames();
    const flags = pickerBody.querySelector('[data-emoji-group="flags"]');
    check(Math.abs(flags.getBoundingClientRect().top - pickerBody.getBoundingClientRect().top) <= 2,
      'Category navigation lands exactly on the category while later glyphs are still pending');
    check(visibleCells().length > 0 && visibleCells().every(drawn), 'Scrolling draws the glyphs it reveals');
    for (let attempt = 0; attempt < 400 && !catalogCells().every(drawn); attempt++) await wait(50);
    check(catalogCells().every(drawn), 'The remaining glyphs are drawn while the renderer is idle');
    const search = document.querySelector('.emoji-picker-search-input');
    search.value = 'coracao';
    search.dispatchEvent(new Event('input'));
    const results = [...pickerBody.querySelectorAll('[data-emoji]')];
    check(results.length > 0 && visibleCells().length > 0 && visibleCells().every(drawn), 'Search results draw their visible glyphs at once');
    results[0].click();
    check(selected.at(-1) === results[0].dataset.emoji, 'A search result selects its emoji');
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const recent = pickerBody.querySelector('[data-emoji-group="recent"] [data-emoji]');
    check(recent && recent.dataset.emoji === selected.at(-1) && drawn(recent), 'Recent emojis are drawn as soon as they are listed');
    setReduced(true);
    document.querySelector('[data-goto-group="smileys"]').click();
    check(calls.at(-1).behavior === 'instant', 'Emoji categories honor reduced motion');
    picker.close();
    laterPicker = new EmojiPicker(pickerOptions);
    await laterPicker.open();
    pickerBody = document.querySelector('.emoji-picker:not([data-ui-closing]) .emoji-picker-body');
    const laterDrawn = catalogCells().filter(drawn).length;
    check(laterDrawn > 0 && laterDrawn < 300 && visibleCells().length > 0 && visibleCells().every(drawn),
      `Later pickers draw only the visible glyphs, within the opening click (${laterDrawn} drawn)`);
    laterPicker.close();
    const idleApis = { request: window.requestIdleCallback, cancel: window.cancelIdleCallback };
    window.requestIdleCallback = undefined;
    window.cancelIdleCallback = undefined;
    try {
      safariPicker = new EmojiPicker(pickerOptions);
      await safariPicker.open();
      pickerBody = document.querySelector('.emoji-picker:not([data-ui-closing]) .emoji-picker-body');
      for (let attempt = 0; attempt < 400 && !catalogCells().every(drawn); attempt++) await wait(50);
      check(catalogCells().length === catalogSize && catalogCells().every(drawn),
        'Without requestIdleCallback (Safari) the picker still lists and draws every emoji');
      safariPicker.close();
    } finally {
      window.requestIdleCallback = idleApis.request;
      window.cancelIdleCallback = idleApis.cancel;
    }
  } finally {
    picker.destroy();
    laterPicker?.destroy();
    safariPicker?.destroy();
    anchor.remove();
  }

  // D4: a sticker folder Main refuses to list is shown as unavailable, never as an empty folder.
  const [{ stickerService }, { settingsStore: stickerSettings }] = await Promise.all([
    import('/core/StickerService.ts'), import('/stores/settingsStore.ts'),
  ]);
  const savedApi = window.api, savedStickerFolder = stickerSettings.stickersFolderPath;
  const stickerAnchor = document.createElement('button');
  document.body.append(stickerAnchor);
  const stickerPicker = new EmojiPicker({ container: document.body, anchor: stickerAnchor, floating: true,
    onSelectEmoji() {}, onSelectSticker() {} });
  try {
    language.setLanguage('pt-BR');
    let listing = async () => { throw new Error('This sticker folder was not confirmed on this computer.'); };
    window.api = { listStickers: folder => listing(folder) };
    stickerSettings.stickersFolderPath = 'C:\\Figurinhas restauradas';
    stickerService.reset();
    await stickerPicker.open();
    document.querySelector('.emoji-picker:not([data-ui-closing]) [data-picker-tab="stickers"]').click();
    const stickerBody = () => document.querySelector('.emoji-picker:not([data-ui-closing]) .emoji-picker-body').textContent;
    await settled(() => !stickerBody().includes(language.t('emojiPicker.loadingStickers')));
    check(stickerBody().includes(language.t('emojiPicker.folderUnavailableTitle'))
      && !stickerBody().includes(language.t('emojiPicker.emptyFolderTitle')),
    'A refused sticker folder is shown as unavailable, not as an empty folder');
    const reload = document.querySelector('.emoji-picker:not([data-ui-closing]) .emoji-picker-refresh-btn');
    check(reload && document.querySelector('.emoji-picker:not([data-ui-closing]) .emoji-picker-folder-btn'),
      'Reload (which may confirm the folder) and choosing another folder stay available');
    listing = async () => [];
    reload.click();
    await settled(() => stickerBody().includes(language.t('emojiPicker.emptyFolderTitle')));
    check(!stickerBody().includes(language.t('emojiPicker.folderUnavailableTitle')),
      'A listing that succeeds again clears the unavailable state');
  } finally {
    stickerPicker.destroy();
    stickerAnchor.remove();
    window.api = savedApi;
    stickerSettings.stickersFolderPath = savedStickerFolder;
    stickerService.reset();
  }

  language.setLanguage('pt-BR');
  const appModal = new SettingsModal();
  for (const tab of Object.values(appModal)) {
    if (tab && typeof tab === 'object' && typeof tab.renderHtml === 'function') tab.attachEvents = async () => {};
  }
  appModal.voiceVideoTab.refreshDevices = async () => {};
  appModal.voiceVideoTab.startVadMeter = () => {};
  appModal.aboutTab.loadAppVersion = async () => {};
  window.settingsPreviews = {};
  const verifyTabs = async (modalRoot, kind) => {
    for (const trigger of modalRoot.querySelectorAll('.settings-tab-btn[data-tab]')) {
      trigger.click();
      await wait();
      const panel = modalRoot.querySelector(`#tab-panel-${trigger.dataset.tab}`);
      const targets = Array.from(panel.querySelectorAll('[data-settings-section]')).filter(target => target.checkVisibility());
      const links = Array.from(modalRoot.querySelectorAll('.settings-section-nav[aria-hidden="false"] .settings-section-link'));
      check(targets.length > 0 && links.length === targets.length, `${kind}/${trigger.dataset.tab} exposes its actual visible sections`);
      check(new Set(targets.map(target => target.dataset.settingsSection)).size === targets.length
        && links.every((link, index) => link.textContent === targets[index].dataset.settingsLabel && link.type === 'button'),
      `${kind}/${trigger.dataset.tab} uses unique translated sections and non-submitting buttons`);
      links.at(-1).click();
      check(links.at(-1).getAttribute('aria-current') === 'location', `${kind}/${trigger.dataset.tab} selects the requested section`);
      if (trigger.dataset.tab === (kind === 'app' ? 'account' : 'general')) {
        window.settingsPreviews[kind] = {
          markup: modalRoot.outerHTML,
          contentScroll: modalRoot.querySelector('.settings-content-body').scrollTop,
          sidebarScroll: modalRoot.querySelector('.settings-sidebar').scrollTop,
        };
      }
    }
  };
  // Every switch is announced as a switch, with a name, and shows where the keyboard is (#490).
  const unnamedSwitches = modalRoot => [...modalRoot.querySelectorAll('.toggle-switch input')].filter((input) => {
    const named = input.getAttribute('aria-label')?.trim()
      || (input.getAttribute('aria-labelledby') ?? '').split(/\s+/).some(id => document.getElementById(id)?.textContent.trim())
      || [...(input.labels ?? [])].some(label => label.textContent.trim());
    return input.getAttribute('role') !== 'switch' || !named;
  }).map(input => input.id || input.className || input.outerHTML.slice(0, 80));
  await appModal.open();
  const appRoot = document.querySelector('.modal-backdrop--settings');
  await verifyTabs(appRoot, 'app');
  const appUnnamed = unnamedSwitches(appRoot);
  check(appRoot.querySelectorAll('.toggle-switch input').length > 10 && !appUnnamed.length,
    `Every settings switch is a named switch (${appUnnamed.join(', ')})`);
  const focusedSwitch = appRoot.querySelector('#checkbox-update-beta');
  focusedSwitch.focus({ focusVisible: true });
  check(focusedSwitch.matches(':focus-visible') && getComputedStyle(focusedSwitch.closest('.toggle-switch').querySelector('.toggle-slider')).outlineStyle === 'solid',
    'A switch reached by the keyboard shows its focus');
  appModal.close();
  check(!document.querySelector('.settings-section-nav'), 'Closing app settings cleans up its section navigation');
  for (const section of ['camera', 'noise-suppression']) {
    await appModal.open('voice_video', section);
    const modalRoot = document.querySelector('.modal-backdrop--settings');
    check(modalRoot.querySelector('.settings-tab-btn.active')?.dataset.tab === 'voice_video'
      && modalRoot.querySelector(`.settings-section-link[data-section-target="${section}"]`)?.getAttribute('aria-current') === 'location',
    `Quick ${section} navigation opens and selects its requested voice/video subsection`);
    await settled(() => modalRoot.querySelector('.settings-content-body').scrollTop > 100);
    check(modalRoot.querySelector('.settings-content-body').scrollTop > 100,
      `Quick ${section} navigation scrolls the settings body instead of opening its unrelated default section`);
    appModal.close();
  }

  serverStore.setServerDetails({
    id: 'settings-server', name: 'Settings server', createdAt: 1, maxUsers: 10, voiceStates: {},
    channels: [], members: [], knownMembers: [], roles: [], userRoles: [],
    myPermissions: 2147483647,
  }, { id: 'settings-user', sessionId: 'settings-session', nickname: 'Settings user', status: 'ONLINE', joinedAt: 1 });
  const serverModal = new ServerSettingsModal();
  serverModal.generalTab.attach = () => () => {};
  serverModal.rolesTab.attachEvents = () => {};
  serverModal.botsTab.attachEvents = () => {};
  serverModal.open();
  const serverRoot = document.querySelector('.modal-backdrop');
  await verifyTabs(serverRoot, 'server');
  const serverUnnamed = unnamedSwitches(serverRoot);
  check(serverRoot.querySelectorAll('.toggle-switch input').length > 5 && !serverUnnamed.length,
    `Every server settings switch is a named switch (${serverUnnamed.join(', ')})`);
  serverRoot.querySelector('[data-tab="bots"]').click();
  await wait();
  check(JSON.stringify(Array.from(serverRoot.querySelectorAll('.settings-section-nav[aria-hidden="false"] .settings-section-link'))
    .map(link => link.dataset.sectionTarget)) === JSON.stringify(['install-bot', 'manual-link-bot', 'bots']),
  'Server bots navigation indexes the URL flow first and keeps the collapsed advanced section reachable');
  serverModal.close();
  serverStore.myPermissions = 0;
  serverModal.open('general');
  check(!document.querySelector('[data-tab="roles"]:not([hidden]), [data-tab="members"]:not([hidden]), [data-tab="bots"]:not([hidden])'),
    'Subsection navigation never exposes tabs unavailable to the current permissions');
  serverModal.close();
  check(!document.querySelector('.settings-section-nav'), 'Closing server settings cleans up its section navigation');

  // Account nickname (#567): a refused name never reaches the save callback, and
  // accents and emoji are saved trimmed and in NFC.
  const { AccountTab } = await import('/views/settings/tabs/AccountTab.ts');
  const account = new AccountTab();
  const accountRoot = document.createElement('div');
  accountRoot.innerHTML = account.renderHtml();
  document.body.append(accountRoot);
  const savedNicknames = [];
  const nicknameErrors = [];
  account.attachEvents(accountRoot, {
    onSaveNickname: async name => { savedNicknames.push(name); },
    onAvatarChanged: async () => {},
    onReloadModal: () => {},
    showError: message => nicknameErrors.push(message),
  });
  const nicknameInput = accountRoot.querySelector('#settings-nickname-input');
  const saveNickname = accountRoot.querySelector('#btn-save-nickname');
  check(saveNickname.disabled, 'There is nothing to save until the nickname changes');
  const typeNickname = value => {
    nicknameInput.value = value;
    nicknameInput.dispatchEvent(new Event('input', { bubbles: true }));
  };
  typeNickname('Ad\u200Bmin');
  saveNickname.click();
  check(nicknameErrors.at(-1) === language.t('identity.nicknameInvalidCharacters') && savedNicknames.length === 0,
    'An invisible character in the nickname is explained and never saved');
  typeNickname(' Joa\u0303o 🐒 ');
  saveNickname.click();
  await wait(0);
  check(savedNicknames.length === 1 && savedNicknames[0] === 'João 🐒' && nicknameErrors.length === 1,
    'An accented nickname with emoji is saved trimmed and in NFC');
  check(saveNickname.disabled, 'Saving the nickname leaves nothing to save');
  account.cleanup();
  accountRoot.remove();
  window.matchMedia = originalMatchMedia;
  return checks;
}
