const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const { test } = require('node:test');
  const assert = require('node:assert/strict');
  test('category controls, inheritance and persistence work with pointer and keyboard in both locales', { timeout: 120000 }, async () => {
    const profile = path.join(root, 'dist-test', `category-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_CATEGORY_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      const result = await new Promise((resolve, reject) => {
        const child = spawn(require('electron'), [__filename], { cwd: root, env, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(result, 0);
    } finally {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
} else {
  const { app, BrowserWindow } = require('electron');
  const { emulateViewport } = require('./mobileViewport.cjs');
  const { installReorderClock } = require('./pointerReorderClock.cjs');
  app.setPath('userData', process.env.MONKY_CATEGORY_PROFILE);
  app.on('window-all-closed', () => {});
  let vite, browser, timeout;
  const finish = async (code) => {
    clearTimeout(timeout);
    if (browser && !browser.isDestroyed()) browser.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    const { createServer } = await import('vite');
    const fonts = ['material-symbols/outlined.css', '@fontsource/inter/400.css', '@fontsource/inter/600.css']
      .map(id => `<link rel="stylesheet" href="/@fs/${require.resolve(id).replaceAll('\\', '/')}">`).join('');
    vite = await createServer({
      configFile: path.join(root, 'vite.config.ts'), logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
      plugins: [{
        name: 'category-regression',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__categories__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles/theme.css"><link rel="stylesheet" href="/styles/dropdowns.css">${fonts}</head><body></body></html>`);
          });
        },
      }],
    });
    await new Promise((resolve, reject) => {
      vite.httpServer.once('error', reject);
      vite.httpServer.listen(0, '127.0.0.1', resolve);
    });
    browser = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: {
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true,
    } });
    browser.webContents.debugger.attach('1.3');
    const touch = (type, point) => browser.webContents.debugger.sendCommand('Input.dispatchTouchEvent', {
      type, touchPoints: point ? [{ x: point.x, y: point.y }] : [],
    });
    const frames = () => browser.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    // Native input and its effects land asynchronously; poll instead of trusting a fixed sleep.
    const pageBecomes = (expression, timeout = 5000) => browser.webContents.executeJavaScript(`new Promise(resolve => {
      const started = performance.now();
      const probe = () => {
        if (${expression}) resolve(true);
        else if (performance.now() - started > ${timeout}) resolve(false);
        else requestAnimationFrame(probe);
      };
      probe();
    })`);
    const drag = async (from, to) => {
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...from });
      await new Promise(resolve => setTimeout(resolve, 20));
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
      for (let step = 1; step <= 8; step++) {
        browser.webContents.sendInputEvent({
          type: 'mouseMove',
          x: Math.round(from.x + (to.x - from.x) * step / 8),
          y: Math.round(from.y + (to.y - from.y) * step / 8),
          modifiers: ['leftButtonDown'],
        });
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...to });
      await new Promise(resolve => setTimeout(resolve, 80));
    };
    const key = async (keyCode, modifiers = [], deliveryDelay = 0) => {
      const inputKeyCode = { ArrowDown: 'Down', ArrowUp: 'Up', ArrowLeft: 'Left', ArrowRight: 'Right' }[keyCode] ?? keyCode;
      await browser.webContents.executeJavaScript(`window.categoryKeyDelivery = new Promise((resolve, reject) => {
        const events = [];
        const received = event => {
          events.push({ key: event.key, code: event.code, trusted: event.isTrusted });
          if (!event.isTrusted || event.key.toLowerCase() !== ${JSON.stringify(keyCode.toLowerCase())}) return;
          clearTimeout(timer);
          window.removeEventListener('keyup', received, true);
          resolve();
        };
        const timer = setTimeout(() => {
          window.removeEventListener('keyup', received, true);
          reject(new Error('Native key was not delivered: ' + ${JSON.stringify(keyCode)} + '; ' + JSON.stringify({
            events, active: document.activeElement?.outerHTML, query: document.querySelector('[data-audience-search]')?.value,
          })));
        }, 5000);
        window.addEventListener('keyup', received, true);
      }); void 0`);
      const send = () => {
        browser.webContents.sendInputEvent({ type: 'keyDown', keyCode: inputKeyCode, modifiers });
        if (keyCode === 'Enter') browser.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
        browser.webContents.sendInputEvent({ type: 'keyUp', keyCode: inputKeyCode, modifiers });
      };
      if (deliveryDelay) setTimeout(send, deliveryDelay);
      else send();
      await browser.webContents.executeJavaScript('window.categoryKeyDelivery');
      await browser.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    };
    // Chromium leaves Cmd+A to the macOS application menu, which synthetic input bypasses;
    // run the same editing command the menu role would execute.
    const selectAllText = async (deliveryDelay = 0) => {
      if (process.platform !== 'darwin') return key('A', ['control'], deliveryDelay);
      browser.webContents.selectAll();
      await browser.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        let frames = 0;
        const selected = () => {
          const field = document.activeElement;
          if (field && 'selectionStart' in field && field.selectionStart === 0 && field.selectionEnd === field.value.length) resolve();
          else if (++frames > 180) reject(new Error('Select all did not reach the focused field: ' + field?.outerHTML));
          else requestAnimationFrame(selected);
        };
        selected();
      })`);
    };
    const resize = async (width) => {
      await browser.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width, height: 850, deviceScaleFactor: 1, mobile: false,
      });
      await browser.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        let frames = 0;
        const ready = () => {
          if (innerWidth === ${width}) requestAnimationFrame(() => requestAnimationFrame(resolve));
          else if (++frames > 120) reject(new Error('Viewport resize timed out'));
          else requestAnimationFrame(ready);
        };
        ready();
      })`);
    };
    const click = async (selector) => {
      // A real user's scroll is delivered before their click; wait for ours so a scroll-dismissed popup is not closed by it.
      const point = await browser.webContents.executeJavaScript(`(async () => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return { failure: 'Missing pointer target: ' + ${JSON.stringify(selector)} };
        element.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const box = element.getBoundingClientRect();
        const point = { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
        const hit = document.elementFromPoint(point.x, point.y);
        if (!box.width || !box.height || hit !== element && !element.contains(hit)) {
          return { failure: 'Pointer target is covered: ' + ${JSON.stringify(selector)} + ' by ' + hit?.outerHTML.slice(0, 200) };
        }
        return point;
      })()`);
      if (point.failure) throw new Error(point.failure);
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...point });
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
      await browser.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    };
    const dragChannelToSelector = async (from, selector, yRatio = 0.5, expectShift = true, beforeRelease = null) => {
      const targetBefore = await browser.webContents.executeJavaScript(`(() => {
        const target = document.querySelector(${JSON.stringify(selector)});
        const box = target.getBoundingClientRect();
        return { x: Math.round(box.left + Math.min(80, box.width / 2)), y: Math.round(box.top + box.height * ${yRatio}),
          top: box.top, layoutTop: box.top - target.closest('#channel-categories-list').getBoundingClientRect().top,
          scroll: target.closest('.channels-list-container').scrollTop };
      })()`);
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...from });
      await new Promise(resolve => setTimeout(resolve, 20));
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
      browser.webContents.sendInputEvent({
        type: 'mouseMove',
        x: from.x + 7,
        y: from.y + 7,
        modifiers: ['leftButtonDown'],
      });
      // Native input is delivered asynchronously; measure only after the renderer starts the drag.
      const targetAfter = await browser.webContents.executeJavaScript(`new Promise(resolve => {
        const started = performance.now();
        let lastY = null;
        let stableFrames = 0;
        const measure = () => {
          if (!document.querySelector('.channel-reorder-active .channel-dragging')) {
            if (performance.now() - started > 3000) resolve({ failure: 'The channel pointer drag did not start' });
            else requestAnimationFrame(measure);
            return;
          }
          const target = document.querySelector(${JSON.stringify(selector)});
          const box = target.getBoundingClientRect();
          const sample = { x: Math.round(box.left + Math.min(80, box.width / 2)), y: Math.round(box.top + box.height * ${yRatio}),
            top: box.top, layoutTop: box.top - target.closest('#channel-categories-list').getBoundingClientRect().top,
            scroll: target.closest('.channels-list-container').scrollTop };
          // Older servers reveal Uncategorized above the categories during a drag;
          // the shared root widens its slots instead. Either way, aim only once
          // the target has settled.
          if (!${JSON.stringify(expectShift)} || sample.top > ${JSON.stringify(targetBefore.top)} + 1) {
            if (lastY !== null && Math.abs(sample.y - lastY) <= 0.5) stableFrames++;
            else stableFrames = 0;
            lastY = sample.y;
            if (stableFrames >= 2) {
              resolve(sample);
              return;
            }
          } else {
            stableFrames = 0;
            lastY = sample.y;
          }
          if (performance.now() - started > 3000) {
            resolve({ failure: 'The destination category did not shift during channel drag', sample });
            return;
          }
          requestAnimationFrame(measure);
        };
        measure();
      })`);
      if (targetAfter.failure) throw new Error(targetAfter.failure);
      for (let step = 1; step <= 8; step++) {
        browser.webContents.sendInputEvent({
          type: 'mouseMove',
          x: Math.round((from.x + 7) + (targetAfter.x - (from.x + 7)) * step / 8),
          y: Math.round((from.y + 7) + (targetAfter.y - (from.y + 7)) * step / 8),
          modifiers: ['leftButtonDown'],
        });
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (beforeRelease) await beforeRelease();
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: targetAfter.x, y: targetAfter.y });
      await new Promise(resolve => setTimeout(resolve, 80));
      return { targetBefore, targetAfter };
    };
    let phase = 'loading';
    timeout = setTimeout(() => { console.error(`Category DOM timeout: ${phase}`); void finish(1); }, 90000);
    for (const locale of ['pt-BR', 'en']) {
      phase = `${locale} loading`;
      await browser.loadURL(`http://127.0.0.1:${vite.httpServer.address().port}/__categories__`);
      await emulateViewport(browser.webContents, 1100, 850, { mobile: false });
      await resize(1100);
      await browser.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      await browser.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: locale === 'pt-BR' ? 'reduce' : 'no-preference' }],
      });
      phase = `${locale} forms`;
      const initial = await browser.webContents.executeJavaScript(`(${regression.toString()})(${JSON.stringify(locale)})
        .then(() => null).catch(error => ({ failure: error.stack || String(error) }))`, true);
      if (initial?.failure) throw new Error(initial.failure);
      phase = `${locale} desktop controls`;
      await browser.webContents.executeJavaScript(
        'Promise.allSettled(document.getAnimations({ subtree: true }).map(animation => animation.finished))'
      );
      await browser.webContents.executeJavaScript(
        'document.querySelectorAll(".modal-backdrop").forEach(element => element.remove())'
      );
      browser.focus();
      browser.webContents.focus();
      browser.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'SPACE' });
      browser.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'SPACE' });
      if (!await pageBecomes(`document.querySelector('[data-collapse-category="category"]')?.getAttribute('aria-expanded') === 'true'`)) {
        throw new Error('Space did not expand the focused category button');
      }
      // The tree is one Tab stop: the arrows go from the category to its rooms,
      // Shift+F10 opens a room's menu and Escape hands the focus back to the room.
      await key('ArrowDown');
      if (!await pageBecomes(`document.activeElement?.matches('.channel-item[data-channel-id]') && document.activeElement.tabIndex === 0
        && [...document.querySelectorAll('#channel-categories-list [tabindex="0"]')].length === 1`)) {
        throw new Error('The down arrow did not move to the first room as the tree\'s only Tab stop');
      }
      await key('F10', ['shift']);
      if (!await pageBecomes(`document.querySelector('.floating-context-menu:not([data-ui-closing])')?.contains(document.activeElement)`)) {
        throw new Error('Shift+F10 did not open the room\'s menu with the focus in it');
      }
      await key('Escape');
      if (!await pageBecomes(`document.activeElement?.matches('.channel-item[data-channel-id]')
        && !document.querySelector('.floating-context-menu:not([data-ui-closing])')`)) {
        throw new Error('Escape did not give the focus back to the room');
      }
      const points = await browser.webContents.executeJavaScript(`(() => {
        const point = (selector, yRatio = 0.5) => {
          const box = document.querySelector(selector).getBoundingClientRect();
          return { x: Math.round(box.left + Math.min(80, box.width / 2)), y: Math.round(box.top + box.height * yRatio) };
        };
        return {
          channel: point('.channel-item[data-channel-id="voice"]'),
          category: point('[data-category-id="category"] > .category-title'),
          destination: point('[data-category-id="destination"] > .category-title', 0.75),
        };
      })()`);
      const channelDragGeometry = await dragChannelToSelector(
        points.channel,
        '[data-category-id="destination"] > .category-title',
        0.75,
        true,
        async () => {
          // The list keeps the pointer while the dragged row is redrawn under it (R-SHELL-12).
          const repaint = await browser.webContents.executeJavaScript(`(() => {
            const list = document.querySelector('#channel-categories-list');
            const before = document.querySelector('.channel-item[data-channel-id="voice"]');
            const held = list.hasPointerCapture(1);
            window.categoryRenameChannel('voice', 'voice repainted');
            const after = document.querySelector('.channel-item[data-channel-id="voice"]');
            return { held, replaced: !!after && after !== before, stillHeld: list.hasPointerCapture(1),
              marked: !!document.querySelector('.channel-reorder-active .channel-dragging[data-channel-id="voice"]') };
          })()`);
          if (!repaint.held || !repaint.replaced || !repaint.stillHeld || !repaint.marked) {
            throw new Error('Redrawing the dragged channel lost the drag: ' + JSON.stringify(repaint));
          }
        },
      );
      if (channelDragGeometry.targetAfter.top <= channelDragGeometry.targetBefore.top) {
        throw new Error('The Uncategorized target did not push existing categories down during channel drag: ' +
          JSON.stringify(channelDragGeometry));
      }
      const channelMoved = await pageBecomes(`window.categoryTestRequests.some(({ type, payload }) =>
        type === 'CHANNEL_UPDATE' && payload.channelId === 'voice' && payload.categoryId === 'destination')`);
      if (!channelMoved) {
        const diagnostic = await browser.webContents.executeJavaScript(`({
          points: ${JSON.stringify(points)},
          events: window.categoryTestMouseEvents,
          requests: window.categoryTestRequests,
          channelAtStart: document.elementFromPoint(${points.channel.x}, ${points.channel.y})?.outerHTML.slice(0, 160),
          destinationAtEnd: document.elementFromPoint(${points.destination.x}, ${points.destination.y})?.outerHTML.slice(0, 160),
        })`);
        throw new Error(`A real Chromium pointer drag did not move the channel between categories: ${JSON.stringify(diagnostic)}`);
      }
      await browser.webContents.executeJavaScript('window.categoryTestRequests.length = 0');
      await drag(points.category, points.destination);
      const categoryMoved = await pageBecomes(`window.categoryTestRequests.some(({ type, payload }) =>
        type === 'CATEGORY_REORDER' && payload.orderedIds.join(',') === 'destination,category')`);
      if (!categoryMoved) throw new Error('A real Chromium pointer drag did not reorder categories');
      await browser.webContents.executeJavaScript('window.openChannelSettingsProbe(); document.fonts.ready');
      await browser.webContents.executeJavaScript('Promise.allSettled(document.getAnimations({ subtree: true }).map(animation => animation.finished))');
      await click('[data-channel-tab="permissions"]');
      if (!await browser.webContents.executeJavaScript(`!document.querySelector('[data-customize]') && !document.querySelector('.channel-permission-controls').disabled && document.querySelector('[data-sync-category]').hidden`)) {
        throw new Error('Synchronized permissions must be directly editable without a Customize button');
      }
      await click('[data-permission-bit="256"][data-permission-state="deny"]');
      await key('End');
      if (!await browser.webContents.executeJavaScript(`document.querySelector('[data-permission-bit="256"][data-permission-state="allow"]').getAttribute('aria-checked') === 'true'`)) {
        throw new Error('Real keyboard navigation did not select Allow after a pointer selection');
      }
      await click('[data-audience-toggle]');
      if (!await browser.webContents.executeJavaScript(`!!document.querySelector('[data-audience-popup]:popover-open') && document.activeElement.matches('[data-audience-search]')`)) {
        throw new Error('The shared audience dropdown did not open and focus its search in channel settings');
      }
      await key('Escape');
      if (!await browser.webContents.executeJavaScript(`!!document.querySelector('.channel-settings-card:not([hidden])') && !document.querySelector('[data-audience-popup]:popover-open:not([data-ui-closing])')`)) {
        throw new Error('Escape must close the role dropdown without closing channel settings');
      }
      await click('[data-audience-toggle]');
      await browser.webContents.insertText('Additional');
      await key('ArrowDown');
      if (!await browser.webContents.executeJavaScript(`document.activeElement?.matches('[data-audience-kind="role"][data-audience-id="additional"]')`)) {
        throw new Error('Native ArrowDown did not focus the filtered role');
      }
      await key('Enter');
      if (!await browser.webContents.executeJavaScript(`!!document.querySelector('[data-permission-target="role:additional"].active')`)) {
        throw new Error('Keyboard selection did not add the extra role override');
      }
      await key('Escape');
      await click('[data-audience-toggle]');
      // Delivery can lag behind two animation frames; text insertion must await the native key.
      await selectAllText(120);
      await browser.webContents.insertText('ana');
      await key('ArrowDown');
      if (!await browser.webContents.executeJavaScript(`document.querySelector('[data-audience-search]')?.value === 'ana' && document.activeElement?.matches('[data-audience-kind="user"][data-audience-id="member"]')`)) {
        throw new Error('Native select-all and ArrowDown did not focus the filtered member');
      }
      await key('Enter');
      if (!await browser.webContents.executeJavaScript(`!!document.querySelector('[data-permission-target="user:member"].active') && !document.querySelector('[data-audience-id="bot"]')`)) {
        const state = await browser.webContents.executeJavaScript(`({
          active: document.activeElement?.outerHTML, query: document.querySelector('[data-audience-search]')?.value,
          popup: !!document.querySelector('[data-audience-popup]:popover-open'),
          targets: [...document.querySelectorAll('[data-permission-target]')].map(element => element.dataset.permissionTarget),
          options: [...document.querySelectorAll('[data-audience-id]:not([hidden])')].map(element => element.dataset.audienceId),
        })`);
        throw new Error('Searching and selecting a person did not add a member rule or exposed bots: ' + JSON.stringify(state));
      }
      await key('Escape');
      await browser.webContents.executeJavaScript('Promise.allSettled(document.getAnimations({ subtree: true }).map(animation => animation.finished))');
      for (const width of [1100, 320]) {
        await resize(width);
        await browser.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
        const bounds = await browser.webContents.executeJavaScript(`(() => {
          const card = document.querySelector('.channel-settings-card');
          const body = card.querySelector('.settings-content-body');
          const footer = card.querySelector('.modal-footer').getBoundingClientRect();
          const sync = card.querySelector('[data-sync-category]');
          const syncStyle = getComputedStyle(sync);
          return { viewport: innerWidth, card: card.scrollWidth - card.clientWidth,
            body: body.scrollWidth - body.clientWidth, right: card.getBoundingClientRect().right,
            sync: sync.querySelector('[aria-hidden="true"]')?.textContent === 'sync' &&
              syncStyle.fontFamily === getComputedStyle(body).fontFamily &&
              syncStyle.fontSize === '12px' && syncStyle.cursor === 'pointer' &&
              sync.getBoundingClientRect().height >= 32 && sync.getBoundingClientRect().height <= 48 &&
              sync.getBoundingClientRect().right <= card.querySelector('.channel-sync-status').getBoundingClientRect().right,
            footer: footer.bottom <= innerHeight, icons: document.fonts.check('18px "Material Symbols Outlined"'),
            overflow: [...body.querySelectorAll('*')].filter(element => element.getBoundingClientRect().right > body.getBoundingClientRect().right)
              .slice(0, 8).map(element => ({ tag: element.tagName, class: element.className, width: element.getBoundingClientRect().width })) };
        })()`);
        if (process.env.MONKY_COMMUNITY_SCREENSHOTS) {
          fs.writeFileSync(path.join(process.env.MONKY_COMMUNITY_SCREENSHOTS, `channel-settings-${locale}-${width}.png`),
            (await browser.webContents.capturePage()).toPNG());
        }
        if (bounds.card > 1 || bounds.body > 1 || bounds.right > bounds.viewport || !bounds.footer || !bounds.icons || !bounds.sync) {
          throw new Error(`Settings overflow or unloaded icons at ${width}px: ${JSON.stringify(bounds)}`);
        }
        await click('[data-audience-toggle]');
        await selectAllText();
        await key('Backspace');
        const popup = await browser.webContents.executeJavaScript(`(() => {
          const popup = document.querySelector('[data-audience-popup]');
          const box = popup.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
            roles: !!popup.querySelector('[data-audience-kind="role"]:not([hidden])'),
            members: !!popup.querySelector('[data-audience-kind="user"]:not([hidden])') };
        })()`);
        if (popup.left < 0 || popup.right > width || popup.top < 0 || popup.bottom > 850 || !popup.roles || !popup.members) {
          throw new Error(`Role/member picker escaped the viewport or lost its groups: ${JSON.stringify(popup)}`);
        }
        if (process.env.MONKY_COMMUNITY_SCREENSHOTS) {
          fs.writeFileSync(path.join(process.env.MONKY_COMMUNITY_SCREENSHOTS, `channel-settings-picker-${locale}-${width}.png`),
            (await browser.webContents.capturePage()).toPNG());
        }
        await key('Escape');
      }
      await resize(1100);
      await click('[data-sync-category]');
      await browser.webContents.executeJavaScript('Promise.allSettled(document.getAnimations({ subtree: true }).map(animation => animation.finished))');
      await click('[data-action="cancel"]');
      if (!await browser.webContents.executeJavaScript(`!document.querySelector('[data-sync-category]').hidden && !!document.querySelector('[data-permission-target="role:additional"]') && !!document.querySelector('[data-permission-target="user:member"]')`)) {
        throw new Error('Cancelling synchronization lost the local draft');
      }
      await click('[data-sync-category]');
      await browser.webContents.executeJavaScript('Promise.allSettled(document.getAnimations({ subtree: true }).map(animation => animation.finished))');
      await click('[data-action="confirm"]');
      if (!await browser.webContents.executeJavaScript(`!document.querySelector('.channel-permission-controls').disabled && document.querySelector('[data-sync-category]').hidden && !document.querySelector('[data-permission-target="role:additional"]') && !document.querySelector('[data-permission-target="user:member"]')`)) {
        throw new Error('Confirmed synchronization did not replace local overrides');
      }
      await click('#btn-save');
      if (!await browser.webContents.executeJavaScript(`window.categoryTestRequests.at(-1).payload.inheritCategoryPermissions === true && !('permissionOverwrites' in window.categoryTestRequests.at(-1).payload)`)) {
        throw new Error('Saving synchronization did not preserve live category inheritance');
      }
      // Shared root: loose channels sit anywhere among categories, moved with a real pointer.
      phase = `${locale} desktop shared root`;
      const treeLayout = adjacent => browser.webContents.executeJavaScript(`window.categoryTreeFixture(${adjacent})`);
      const layout = await treeLayout(false);
      if (JSON.stringify(layout) !== JSON.stringify(['gap:', 'category:voice|text', ':loose', 'destination:', ':tail', 'end:'])) {
        throw new Error('The shared root did not interleave loose channels with categories: ' + JSON.stringify(layout));
      }
      const rootRequest = async (expected, label) => {
        const found = await pageBecomes(`window.categoryTestRequests.some(({ type, payload }) =>
          type === 'CHANNEL_REORDER' && payload.categoryId === null && payload.orderedIds.join(',') === ${JSON.stringify(expected.join(','))})`);
        if (!found) throw new Error(`${label}: ${JSON.stringify(await browser.webContents.executeJavaScript('window.categoryTestRequests'))}`);
        await browser.webContents.executeJavaScript('window.categoryTestRequests.length = 0');
      };
      const rootPoint = (selector, yRatio = 0.5) => browser.webContents.executeJavaScript(`(() => {
        const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(box.left + Math.min(80, box.width / 2)), y: Math.round(box.top + box.height * ${yRatio}) };
      })()`);
      const treeAtRest = () => browser.webContents.executeJavaScript(
        'Promise.allSettled(document.getAnimations().map(animation => animation.finished)).then(() => undefined)');
      // The slots fold back with a transition after each drop, moving the rows: press only once they stopped.
      const restingPoint = async (...point) => {
        await treeAtRest();
        return rootPoint(...point);
      };
      // Any part of a category's name takes the channel in; leaving is the slots' job.
      await dragChannelToSelector(await restingPoint('.channel-item[data-channel-id="tail"]'),
        '[data-category-id="destination"] > .category-title', 0.2, false);
      if (!await pageBecomes(`window.categoryTestRequests.some(({ type, payload }) =>
          type === 'CHANNEL_UPDATE' && payload.channelId === 'tail' && payload.categoryId === 'destination') &&
        window.categoryTestRequests.some(({ type, payload }) =>
          type === 'CHANNEL_REORDER' && payload.categoryId === 'destination' && payload.orderedIds.join(',') === 'tail')`)) {
        throw new Error('The top of a category name did not move the channel into that category: ' +
          JSON.stringify(await browser.webContents.executeJavaScript('window.categoryTestRequests')));
      }
      await browser.webContents.executeJavaScript('window.categoryTestRequests.length = 0');
      await dragChannelToSelector(await restingPoint('.channel-item[data-channel-id="tail"]'), '[data-root-gap="category"]', 0.5, false, async () => {
        // Every slot names itself while dragging; only the one under the pointer is highlighted.
        if (!await pageBecomes(`(() => {
          const label = selector => document.querySelector(selector + ' .channel-tree-gap-label');
          const shown = selector => getComputedStyle(label(selector)).opacity === '1' && label(selector).textContent.trim().length > 0;
          return document.querySelector('[data-root-gap="category"]').classList.contains('channel-category-drop-target') &&
            !document.querySelector('.channel-tree-end-dropzone').classList.contains('channel-category-drop-target') &&
            shown('[data-root-gap="category"]') && shown('.channel-tree-end-dropzone') &&
            document.querySelector('[data-root-gap="category"]').getBoundingClientRect().height >= 24;
        })()`)) {
          throw new Error('The slots were not all labelled or the slot under the pointer was not the only one highlighted');
        }
      });
      await rootRequest(['tail', 'category', 'loose', 'destination'], 'A loose channel did not move into the slot above the first category');
      // Categories next to each other get a slot between them, sized as the usual spacing at rest.
      const adjacentLayout = await treeLayout(true);
      if (JSON.stringify(adjacentLayout) !== JSON.stringify(['gap:', 'category:voice|text', 'gap:', 'destination:', ':loose|tail', 'end:'])) {
        throw new Error('Adjacent categories did not get a slot between them: ' + JSON.stringify(adjacentLayout));
      }
      // Slots the tree kept from the drag fold back with their transition: measure them once at rest (R-SHELL-11).
      await treeAtRest();
      const restingSlots = await browser.webContents.executeJavaScript(`[...document.querySelectorAll('[data-root-gap]')]
        .map(slot => slot.getBoundingClientRect().height + ':' + getComputedStyle(slot.querySelector('.channel-tree-gap-label')).opacity)`);
      if (JSON.stringify(restingSlots) !== JSON.stringify(['0:0', '16:0', '0:0'])) {
        throw new Error('Resting slots changed the list spacing or showed their label: ' + JSON.stringify(restingSlots));
      }
      await dragChannelToSelector(await restingPoint('.channel-item[data-channel-id="voice"]'), '[data-root-gap="destination"]', 0.5, false);
      if (!await pageBecomes(`window.categoryTestRequests.some(({ type, payload }) =>
        type === 'CHANNEL_UPDATE' && payload.channelId === 'voice' && payload.categoryId === null)`)) {
        throw new Error('Leaving a category between two categories did not detach the channel first');
      }
      await rootRequest(['category', 'voice', 'destination', 'loose', 'tail'], 'A channel did not leave its category into the slot between categories');
      await treeLayout(false);
      await drag(await restingPoint('[data-category-id="destination"] > .category-title'),
        await rootPoint('.channel-item[data-channel-id="loose"]', 0.2));
      await rootRequest(['category', 'destination', 'loose', 'tail'], 'A category did not move above a loose channel');
      await browser.webContents.executeJavaScript(`document.querySelector('[data-category-channels=""]').style.minHeight = '96px'`);
      await dragChannelToSelector(await restingPoint('.channel-item[data-channel-id="text"]'), '[data-category-channels=""]', 0.85, false);
      await rootRequest(['category', 'loose', 'text', 'destination', 'tail'],
        'Releasing over the empty part of a loose group did not keep the channel in that group');
      await browser.webContents.executeJavaScript(`document.querySelector('[data-category-channels=""]').style.minHeight = ''`);
      await dragChannelToSelector(await restingPoint('.channel-item[data-channel-id="loose"]'), '.channel-tree-end-dropzone', 0.5, false);
      await rootRequest(['category', 'destination', 'tail', 'loose'], 'A loose channel did not move to the end of the list');
      await installReorderClock(browser.webContents);
      await emulateViewport(browser.webContents, 412, 915);
      for (const kind of ['channel', 'category']) {
        phase = `${locale} mobile ${kind}`;
        await treeLayout(false);
        const from = await rootPoint(kind === 'channel'
          ? '.channel-item[data-channel-id="voice"]'
          : '[data-category-id="destination"] > .category-title');
        await touch('touchStart', from);
        if (!await pageBecomes('window.reorderHold.pending() === 1')) throw new Error(`Touch did not arm ${kind} reordering`);
        await browser.webContents.executeJavaScript('window.reorderHold.activate()');
        const active = kind === 'channel' ? '.channel-dragging' : '.category-dragging';
        if (!await pageBecomes(`!!document.querySelector('${active}')`)) throw new Error(`Holding did not highlight the ${kind}`);
        await frames();
        await browser.webContents.executeJavaScript(`Promise.allSettled(document.querySelector('.channels-list-container')
          .getAnimations({ subtree: true }).map(animation => animation.finished))`);
        const to = await rootPoint(kind === 'channel'
          ? '.channel-item[data-channel-id="text"]'
          : '[data-category-id="category"] > .category-title', kind === 'channel' ? 0.9 : 0.2);
        await touch('touchMove', to);
        await frames();
        if (!await pageBecomes(`!!document.querySelector('${active}')`)) throw new Error(`Native pan took over the held ${kind}`);
        await touch('touchEnd');
        const request = kind === 'channel'
          ? `payload.categoryId === 'category' && payload.orderedIds.join(',') === 'text,voice'`
          : `payload.categoryId === null && payload.orderedIds.join(',') === 'destination,category,loose,tail'`;
        if (!await pageBecomes(`window.categoryTestRequests.some(({type,payload}) => type === 'CHANNEL_REORDER' && ${request})`)) {
          throw new Error(`Held ${kind} did not commit its touch drop: ${JSON.stringify(await browser.webContents.executeJavaScript('window.categoryTestRequests'))}`);
        }
        phase = `${locale} mobile scrolling`;
        if (!await pageBecomes(`!document.querySelector('${active}')`)) throw new Error(`Touch release left the ${kind} highlighted`);
      }
      const scrollStart = await browser.webContents.executeJavaScript('window.categoryTouchScrollFixture()');
      await touch('touchStart', scrollStart);
      for (let step = 1; step <= 8; step++) {
        await touch('touchMove', { x: scrollStart.x, y: scrollStart.y - step * 14 });
      }
      // Rest the finger before lifting it: a native fling in this offscreen window crashes Electron's main process.
      const scrollEnd = { x: scrollStart.x, y: scrollStart.y - 8 * 14 };
      for (let rest = 0; rest < 3; rest++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        await touch('touchMove', scrollEnd);
      }
      await touch('touchEnd');
      if (!await pageBecomes(`document.querySelector('.channels-list-container').scrollTop > 40`)) {
        throw new Error('An immediate real touch on channel handles did not scroll the overflowing list');
      }
      if (!await browser.webContents.executeJavaScript(`window.reorderHold.pending() === 0
        && window.categoryTestRequests.length === 0 && !document.querySelector('.channel-dragging, .category-dragging')`)) {
        throw new Error('Scrolling channels left a pending hold or changed their order');
      }
      await browser.webContents.executeJavaScript('window.categoryTouchScrollFixture()');
      await frames();
      phase = `${locale} mobile teardown`;
      const pendingFrom = await rootPoint('.channel-item[data-channel-id="voice"]');
      await touch('touchStart', pendingFrom);
      if (!await pageBecomes('window.reorderHold.pending() === 1')) {
        const probe = await browser.webContents.executeJavaScript(`({
          point: ${JSON.stringify(pendingFrom)},
          hit: document.elementFromPoint(${pendingFrom.x}, ${pendingFrom.y})?.outerHTML.slice(0, 400),
          scrollTop: document.querySelector('.channels-list-container').scrollTop,
          events: window.categoryTestMouseEvents.slice(-5)
        })`);
        throw new Error(`The teardown probe did not arm a hold: ${JSON.stringify(probe)}`);
      }
      await browser.webContents.executeJavaScript('window.categoryTestCleanup()');
      if (!await browser.webContents.executeJavaScript('window.reorderHold.pending() === 0')) {
        throw new Error('Destroying the view did not cancel its pending reorder hold');
      }
      await touch('touchEnd');
      console.log(`Category DOM ${locale}: forms, mixed groups, keyboard, menus, scoped persistence passed`);
    }
    await finish(0);
  }).catch(async (error) => { console.error(error); await finish(1); });
}

async function regression(locale) {
  localStorage.clear();
  const { selectEnhancer } = await import('/core/SelectEnhancer.ts');
  selectEnhancer.init();
  const [{ setLanguage, t }, stores, network, { CategoryModal }, { CreateChannelModal }, { EditChannelModal }, { appEvents }] = await Promise.all([
    import('/i18n/index.ts'), import('/stores/serverStore.ts'), import('/core/NetworkClient.ts'),
    import('/views/CategoryModal.ts'),
    import('/views/CreateChannelModal.ts'), import('/views/EditChannelModal.ts'), import('/core/EventBus.ts'),
  ]);
  setLanguage(locale);
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const store = new stores.ServerStore();
  const category = { id: 'category', serverId: 'server', name: '<Team>', position: 0, createdAt: 1, isPrivate: true, allowedRoleIds: ['role'] };
  const destination = { ...category, id: 'destination', name: 'Destination', position: 1 };
  const channel = (id, type, categoryId) => ({
    id, serverId: 'server', name: id, type, categoryId, inheritCategoryPermissions: true, position: id === 'voice' ? 0 : 1,
    isPrivate: true, allowedRoleIds: ['role'], botCommandsEnabled: true, createdAt: 1,
  });
  const forumThreads = Array.from({ length: 201 }, (_, index) => ({
    ...channel(`thread-${index}`, 'TEXT', category.id),
    forumId: 'forum',
  }));
  const details = {
    id: 'server', name: 'Server', createdAt: 1, maxUsers: 10, hasPassword: false, allowSoundboard: true,
    channels: [channel('voice', 'VOICE', category.id), channel('text', 'TEXT', category.id), channel('loose', 'TEXT', null), ...forumThreads],
    categories: [category, destination], members: [], roles: [{ id: 'role', name: 'Team', color: null, position: 2, permissions: 0, isDefault: false, createdAt: 1 }],
    userRoles: [], myPermissions: 0xFFFFFFFF,
  };
  details.roles.push({ ...details.roles[0], id: 'additional', name: 'Additional role' });
  const user = { id: 'user', clientId: 'key', nickname: 'User', status: 'ONLINE' };
  store.setServerDetails(details, user);
  store.knownMembers.set('member', { ...user, id: 'member', nickname: 'Ána Offline', status: 'DISCONNECTED' });
  store.knownMembers.set('bot', { ...user, id: 'bot', nickname: 'Bot', isBot: true });
  details.knownMembers = [...store.knownMembers.values()];
  store.myPermissions = 546576;
  store.setCategories([{ ...category, isPrivate: false, permissionOverwrites: [{ roleId: null, allow: 0, deny: 512 }] }, destination]);
  check(!store.hasPermission(512, 'text') && store.hasPermission(524288, 'text'),
    'A category-only update revokes inherited reading immediately without hiding the channel');
  store.setCategories([{ ...category, permissionOverwrites: [
    { roleId: null, allow: 0, deny: 524288 },
    { userId: user.id, allow: 524288, deny: 512 },
  ] }, destination]);
  check(store.hasPermission(524288, 'text') && !store.hasPermission(512, 'text') &&
    (store.getUserChannelPermissions('member', 'text') & 524288) === 0,
  'Client inheritance resolves individual visibility and reading only for the matching member');
  store.setCategories(details.categories);
  store.myPermissions = details.myPermissions;
  stores.setActiveServerStore(store);
  const client = new network.NetworkClient();
  client.getStatus = () => 'CONNECTED';
  const requests = [];
  client.sendRequest = async (type, payload) => { requests.push({ type, payload }); return {}; };
  network.setActiveNetworkClient(client);
  const field = (selector) => [...document.querySelectorAll(selector)].find(element =>
    !element.closest('.modal-backdrop[data-ui-closing], .floating-context-menu[data-ui-closing]'));
  const collapsed = selector => field(selector).hidden || field(selector).hasAttribute('data-ui-closing');
  const checkInlineSwitch = (selector) => {
    const toggle = field(selector).closest('.toggle-switch');
    const row = toggle.closest('.channel-privacy-row');
    const info = row.querySelector('.channel-privacy-info').getBoundingClientRect();
    const control = toggle.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    const style = getComputedStyle(row);
    check(info.width > 0 && control.width > 0, `${selector} text and switch are visible`);
    check(control.left >= info.right && Math.abs((control.top + control.bottom) / 2 - (info.top + info.bottom) / 2) < 2,
      `${selector} is alongside the description, not below it`);
    check(Math.abs(control.right - (box.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth))) < 2,
      `${selector} is aligned to the right edge of the row`);
  };
  const change = (selector, value) => {
    const input = field(selector);
    if (typeof value === 'boolean') input.checked = value;
    else input.value = value;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const create = new CreateChannelModal();
  create.open('TEXT', category.id);
  checkInlineSwitch('#input-channel-inherit');
  const createCard = field('.create-channel-modal');
  createCard.style.width = '320px';
  checkInlineSwitch('#input-channel-inherit');
  createCard.style.removeProperty('width');
  check(field('#input-channel-category').value === category.id, 'plus selects the category');
  check(collapsed('#channel-permission-overrides'), 'new channels inherit by default');
  check(field('input[name="channel-type"][value="VOICE"]'), 'voice is available within text-seeded category');
  check(!field('input[type="checkbox"]:not(.toggle-switch input)'), 'checkboxes only inside switches');
  change('#input-channel-inherit', false);
  check(!collapsed('#channel-permission-overrides'), 'override switch reveals existing role controls');
  checkInlineSwitch('#input-channel-private');
  change('#input-channel-name', 'Created');
  change('#input-channel-private', true);
  change('.channel-role-checkbox', true);
  field('#form-create-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.at(-1).payload.categoryId === category.id && requests.at(-1).payload.inheritCategoryPermissions === false, 'create submits category override');
  check(requests.at(-1).payload.allowedRoleIds[0] === 'role', 'create submits allowed roles');
  const sendRequest = client.sendRequest;
  let finishCreate;
  client.sendRequest = () => new Promise(resolve => { finishCreate = resolve; });
  create.open();
  change('#input-channel-name', 'Pending');
  field('#form-create-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  create.close();
  create.open();
  const reopenedCreate = field('.create-channel-modal');
  finishCreate({});
  await flush();
  check(field('.create-channel-modal') === reopenedCreate, 'late channel creation never closes a reopened form');
  create.close();
  client.sendRequest = sendRequest;
  create.open();
  const createDialog = field('.create-channel-modal');
  check(createDialog.getAttribute('role') === 'dialog' && createDialog.getAttribute('aria-modal') === 'true'
    && document.getElementById(createDialog.getAttribute('aria-labelledby'))?.textContent === t('channelModal.title'),
  'Channel creation is announced as a labelled modal dialog');
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(!field('.create-channel-modal'), 'Escape closes channel creation even when focus is outside the form');
  create.open();
  field('#input-channel-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(!field('.create-channel-modal'), 'Escape closes channel creation from its fields');
  const edit = new EditChannelModal();
  edit.open('text');
  check(!field('#input-channel-inherit'), 'Editing uses synchronization status instead of another inheritance switch');
  check(field('[data-channel-tab="general"]') && field('[data-channel-tab="permissions"]'), 'channel settings have a sidebar');
  field('[data-channel-tab="permissions"]').click();
  check(!collapsed('.channel-sync-status') && !field('.channel-permission-controls').disabled &&
    field('[data-sync-category]').hidden && !field('[data-customize]'), 'synchronized permissions are informational and directly editable');
  check(!document.querySelector('[data-permission-bit="1"]') && !document.querySelector('[data-permission-bit="128"]'),
    'server-wide management permissions are not shown in channel rules');
  field('[data-permission-bit="256"][data-permission-state="deny"]').click();
  check(!field('[data-sync-category]').hidden && field('[data-sync-status]').textContent === t('channelPermissions.unsynced'),
    'Changing a permission immediately reveals synchronization without a Customize step');
  field('[data-permission-bit="256"][data-permission-state="inherit"]').click();
  check(field('[data-sync-category]').hidden && field('[data-sync-status]').textContent === t('channelPermissions.synced'),
    'Restoring the category rules removes the synchronization action without a false difference');
  field('[data-audience-toggle]').click();
  field('[data-audience-kind="role"][data-audience-id="additional"]').click();
  field('[data-audience-search]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(field('[data-sync-category]').hidden, 'An all-inherited empty target is not a permission difference');
  field('[data-permission-bit="256"][data-permission-state="deny"]').click();
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.at(-1).payload.inheritCategoryPermissions === false &&
    requests.at(-1).payload.permissionOverwrites.some(rule => rule.roleId === 'additional' && (rule.deny & 256) !== 0),
  'Saving a direct permission edit automatically persists independent rules');
  edit.open('text');
  field('[data-channel-tab="general"]').click();
  change('#input-channel-category', '');
  check(collapsed('.channel-sync-status'), 'uncategorizing removes irrelevant synchronization controls');
  field('[data-channel-tab="permissions"]').click();
  check(!field('.channel-permission-controls').disabled && field('#input-channel-private').checked, 'uncategorizing preserves effective private ACL');
  field('[data-permission-bit="256"][data-permission-state="deny"]').click();
  check(field('[data-permission-bit="256"][data-permission-state="deny"]').getAttribute('aria-checked') === 'true', 'Everyone can deny sending without hiding the channel');
  field('[data-permission-target="role:role"]').click();
  field('[data-permission-bit="256"][data-permission-state="allow"]').click();
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  const rules = requests.at(-1).payload.permissionOverwrites;
  check(requests.at(-1).payload.categoryId === null && rules.some(rule => rule.roleId === null && (rule.deny & 256) !== 0), 'local Everyone denial is saved');
  check(rules.some(rule => rule.roleId === 'role' && (rule.allow & 256) !== 0), 'role grant and existing private visibility are preserved');
  const categoryModal = new CategoryModal();
  categoryModal.open(category);
  check(field('#input-channel-name').value === '<Team>', 'category names are escaped in the shared settings editor');
  check(field('label[for="input-channel-name"]').textContent === t('categories.name'), 'Category editing labels the field as category name');
  field('[data-channel-tab="permissions"]').click();
  field('[data-audience-toggle]').click();
  check(field('[data-audience-id="user"][data-audience-kind="user"]') &&
    !field('[data-audience-id="bot"]'), 'Individual rules allow self and offline humans but not bots');
  field('[data-audience-id="member"][data-audience-kind="user"]').click();
  field('[data-audience-search]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(field('.channel-settings-card'), 'Escape closes only the shared target picker');
  field('[data-permission-bit="256"][data-permission-state="deny"]').click();
  field('[data-channel-tab="general"]').click();
  change('#input-channel-name', 'Renamed');
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.at(-1).type === 'CATEGORY_UPDATE' && requests.at(-1).payload.name === 'Renamed', 'category editing submits');
  check(requests.at(-1).payload.permissionOverwrites.some(rule =>
    rule.userId === 'member' && rule.roleId === undefined && (rule.deny & 256) !== 0),
  'Category editing submits an individual denial without treating it as Everyone');
  edit.open('text');
  client.sendRequest = async () => { throw new Error('Controlled save failure'); };
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(field('#btn-save') && !field('#btn-save').disabled &&
    document.querySelector('.chat-copy-toast-label')?.textContent === 'Controlled save failure',
  'A failed settings save shows an error toast and restores controls for retry');
  client.sendRequest = sendRequest;
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(!field('.channel-settings-card'), 'Retrying a settings save closes the editor after acknowledgement');
  edit.open('text');
  const beforeConflict = requests.length;
  store.setCategories([{ ...category, name: 'Concurrent category change' }, destination]);
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.length === beforeConflict && document.querySelector('.chat-copy-toast-label')?.textContent === t('channelPermissions.changed'),
    'A changed inherited category rejects a stale draft before sending');
  edit.close();
  store.setCategories(details.categories);
  edit.open('text');
  field('#input-channel-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(!field('.channel-settings-card'), 'Escape closes channel editing');
  const initialCategories = [category, destination];
  const updatedCategory = { ...category, permissionOverwrites: [
    { roleId: null, allow: 0, deny: 524288 | 512 },
    { roleId: 'role', allow: 524288, deny: 0 },
  ] };
  store.setCategories([updatedCategory, destination]);
  edit.open('text');
  check(field('[data-sync-category]').hidden &&
    field('[data-permission-bit="512"][data-permission-state="deny"]').getAttribute('aria-checked') === 'true',
  'Opening an inherited channel uses the latest category rules instead of stale channel data');
  edit.close();
  store.setCategories([category, { ...updatedCategory, id: destination.id }]);
  edit.open('text');
  change('#input-channel-category', destination.id);
  check(field('[data-sync-category]').hidden &&
    field('[data-permission-bit="512"][data-permission-state="deny"]').getAttribute('aria-checked') === 'true',
  'Moving a synchronized channel adopts the destination rules immediately');
  const beforeDestinationConflict = requests.length;
  store.setCategories([category, { ...updatedCategory, id: destination.id, name: 'Concurrent destination change' }]);
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.length === beforeDestinationConflict &&
    document.querySelector('.chat-copy-toast-label')?.textContent === t('channelPermissions.changed'),
  'A concurrent change in the selected destination blocks a stale save');
  edit.close();
  store.setCategories(initialCategories);
  const textChannel = store.getChannel('text');
  const originalTextChannel = { ...textChannel };
  Object.assign(textChannel, { inheritCategoryPermissions: false, permissionOverwrites: [
    { roleId: 'role', allow: 524288, deny: 0 },
    { roleId: null, allow: 0, deny: 524288 },
    { userId: 'member', allow: 0, deny: 0 },
  ] });
  edit.open('text');
  check(field('[data-sync-category]').hidden, 'Rule order and empty targets do not create false differences');
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.at(-1).payload.inheritCategoryPermissions === true &&
    !('permissionOverwrites' in requests.at(-1).payload),
  'Matching independent rules save as category inheritance without redundant overrides');
  const legacyRules = [{ roleId: null, allow: 524288, deny: 0 }];
  Object.assign(textChannel, { isPrivate: true, allowedRoleIds: [], permissionOverwrites: legacyRules });
  store.setCategories([{ ...category, isPrivate: false, allowedRoleIds: [], permissionOverwrites: legacyRules }, destination]);
  edit.open('text');
  check(!field('[data-sync-category]').hidden && field('#input-channel-private').checked,
    'Matching bits do not discard a legacy private flag that still excludes bots');
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.at(-1).payload.inheritCategoryPermissions === false,
    'Saving different legacy privacy keeps the channel independent');
  Object.assign(textChannel, { permissionOverwrites: undefined }, originalTextChannel);
  store.setCategories(initialCategories);
  edit.open('text');
  let finishSettings;
  client.sendRequest = () => new Promise(resolve => { finishSettings = resolve; });
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  const previousPermissions = store.myPermissions;
  store.myPermissions = 0;
  store.bus.emit('server.updated');
  check(!field('.channel-settings-card'), 'Losing management immediately closes even a pending editor');
  finishSettings({});
  await flush();
  store.myPermissions = previousPermissions;
  client.sendRequest = sendRequest;
  categoryModal.open();
  field('#input-category-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  check(!field('.modal-backdrop'), 'escape closes category modal');
  categoryModal.open();
  appEvents.emit('session.changed', { key: 'different' });
  check(!field('.modal-backdrop'), 'session changes close category modal');

  console.log(`Category forms ${locale} passed`);
  const { MainView } = await import('/views/MainView.ts');
  const root = document.createElement('div');
  root.innerHTML = '<div class="channels-list-container" tabindex="0"><div id="server-community"></div><div id="channel-categories-list"></div></div>';
  document.body.appendChild(root);
  const view = new MainView(root);
  view.attachChannelListMenu();
  view.renderChannels();
  const cssRules = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules]);
  const categoryHoverRule = cssRules.find(rule => rule.selectorText === '.category-title:hover');
  const channelHoverRule = cssRules.find(rule => rule.selectorText === '.channel-item:hover');
  check(categoryHoverRule && channelHoverRule, 'category and channel hover rules are present');
  check(categoryHoverRule.style.backgroundColor === channelHoverRule.style.backgroundColor &&
    categoryHoverRule.style.color === channelHoverRule.style.color,
  'category hover uses the same background and text colors as channels');
  const list = root.querySelector('.channels-list-container');
  const rightClick = target => target.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: 20, clientY: 20,
  }));
  const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].filter(element => !element.closest('[data-ui-closing]'));
  const menuLabel = item => item.querySelector('span:last-child').textContent;
  rightClick(list);
  check(JSON.stringify(menuItems().map(menuLabel)) === JSON.stringify([
    t('channelModal.title'), t('categories.create'),
  ]), 'empty sidebar offers only channel and category creation in order');
  list.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  check(menuItems().length === 0, 'Left-clicking the sidebar outside its menu dismisses it');
  rightClick(list);
  menuItems()[0].click();
  check(field('#form-create-channel') && field('#input-channel-category').value === '', 'sidebar creates a channel without a category');
  field('#input-channel-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  rightClick(list);
  menuItems()[1].click();
  check(field('#input-category-name'), 'sidebar menu opens category creation');
  field('#input-category-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const permissions = store.myPermissions;
  store.myPermissions = 0;
  rightClick(list);
  check(menuItems().length === 0, 'members without management permission have no sidebar creation menu');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  store.myPermissions = permissions;
  rightClick(root.querySelector('#server-community'));
  check(!field('[role="menu"]'), 'community controls do not open the sidebar creation menu');
  for (const unbind of view.unbindEvents) unbind();
  view.unbindEvents = [];
  rightClick(list);
  check(!field('[role="menu"]'), 'sidebar creation listener is removed during view cleanup');
  view.attachChannelListMenu();
  const grouped = root.querySelector('[data-category-channels="category"]');
  check(grouped.querySelectorAll('.channel-item').length === 2, 'text and voice render in the same category');
  check(grouped.firstElementChild.dataset.channelId === 'voice', 'mixed order is retained');
  check(root.querySelector('[data-category-channels=""]').querySelector('.channel-item').dataset.channelId === 'loose', 'uncategorized channels render');
  const categoryTitle = root.querySelector('[data-category-id="category"] > .category-title');
  rightClick(categoryTitle);
  check(document.querySelectorAll('[role="menuitem"]').length >= 5, 'category contextual menu has management controls');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  rightClick(categoryTitle);
  check(menuItems().some(item => menuLabel(item) === t('categories.edit')), 'right-clicking a category preserves its own menu');
  check(!menuItems().some(item => menuLabel(item) === t('categories.create')), 'category menu is not replaced by the background menu');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  rightClick(root.querySelector('.channel-item[data-channel-id="voice"]'));
  check(menuItems().some(item => menuLabel(item) === t('main.editChannel')), 'right-clicking a channel preserves its own menu');
  check(menuLabel(menuItems()[0]) === t('channelMenu.markAsRead') && menuItems()[0].disabled,
    'mark as read is always the first channel option, disabled when nothing is unread');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  {
    const { chatStore } = await import('/stores/chatStore.ts');
    const mentionsRead = [];
    client.send = (type, payload) => { if (type === 'CHAT_MENTIONS_READ') mentionsRead.push(payload.channelId); };
    chatStore.markUnread('voice');
    chatStore.markMention('voice');
    rightClick(root.querySelector('.channel-item[data-channel-id="voice"]'));
    const markRead = menuItems()[0];
    check(menuLabel(markRead) === t('channelMenu.markAsRead') && !markRead.disabled, 'an unread channel can be marked as read');
    markRead.click();
    check(!chatStore.hasUnread('voice') && !chatStore.hasMention('voice') && mentionsRead.includes('voice'),
      'marking a channel as read clears the dot and the mention, also on the server');
    chatStore.markUnread('voice');
    rightClick(categoryTitle);
    const markCategory = menuItems()[0];
    check(menuLabel(markCategory) === t('categories.markAsRead') && !markCategory.disabled, 'a category with unread channels can be marked as read');
    markCategory.click();
    check(!chatStore.hasUnread('voice'), 'marking the category as read clears its channels');
    const managing = store.myPermissions;
    store.myPermissions = 0;
    chatStore.markUnread('voice');
    rightClick(categoryTitle);
    check(JSON.stringify(menuItems().map(menuLabel)) === JSON.stringify([t('categories.markAsRead')]),
      'members without management permission still get mark as read on a category');
    menuItems()[0].click();
    check(!chatStore.hasUnread('voice'), 'and it works for them');
    store.myPermissions = managing;
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  view.channels.openChannelMenu('voice', 10, 10);
  check(document.querySelector('[aria-haspopup="menu"]'), 'channel movement is offered through contextual submenu');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  // Private rooms wear the padlock on their own glyph instead of a second icon after the name.
  const privateVoiceIcon = root.querySelector('.channel-item[data-channel-id="voice"] .channel-icon--private');
  check(privateVoiceIcon?.querySelector('.channel-icon-glyph')?.textContent === 'volume_up' && privateVoiceIcon.querySelector('svg.channel-icon-lock'),
    'a private voice room wears the padlock on its speaker');
  check(root.querySelector('.channel-item[data-channel-id="text"] .channel-icon--private .channel-icon-glyph')?.textContent === 'tag',
    'a private text room wears the padlock on its #');
  check(![...root.querySelectorAll('.channel-item .material-symbols-outlined')].some(icon => icon.textContent.trim() === 'lock_person'),
    'no second padlock follows the channel name');
  const iconBox = privateVoiceIcon.getBoundingClientRect();
  const lockBox = privateVoiceIcon.querySelector('svg.channel-icon-lock').getBoundingClientRect();
  check(iconBox.width === 16 && lockBox.width === 8 && lockBox.right >= iconBox.right && lockBox.top <= iconBox.top,
    'the padlock sits on the top right corner of the glyph');
  const glyphStyle = getComputedStyle(privateVoiceIcon.querySelector('.channel-icon-glyph'));
  check(glyphStyle.maskImage.includes('linear-gradient') && glyphStyle.maskComposite.includes('exclude'),
    'the glyph is cut where the padlock sits');

  // A limited voice room shows who is inside and its limit; above it, the count turns red.
  const { participantManager } = await import('/core/ParticipantManager.ts');
  store.setServerDetails({
    ...details,
    protocol: { version: 38, minimumVersion: 35, features: ['voice-user-limit', 'afk-channel'] },
    afkChannelId: 'afk',
    channels: [...details.channels.map(item => item.id === 'voice' ? { ...item, maxParticipants: 2 } : item),
      { ...channel('afk', 'VOICE', null), isPrivate: false, allowedRoleIds: [], maxParticipants: 0 }],
  }, user);
  view.renderChannels();
  const limitBadge = () => root.querySelector('.channel-item[data-channel-id="voice"] .voice-user-limit');
  check(limitBadge()?.textContent === '0002' && !limitBadge().classList.contains('voice-user-limit--over'),
    'a limited room shows nobody inside and its limit as two digits each');
  const limitRow = root.querySelector('.channel-item[data-channel-id="voice"]');
  const limitMenu = () => limitRow.querySelector('.channel-menu-btn');
  // The limit shares its slot with how long the call has been going, and both give way together.
  const limitInfo = () => limitBadge().closest('.voice-channel-info');
  check(limitInfo().parentElement.classList.contains('voice-channel-trailing') && limitInfo().parentElement === limitRow.lastElementChild
    && limitBadge().getBoundingClientRect().left >= limitRow.querySelector('.channel-name').getBoundingClientRect().right
    && Math.abs(limitBadge().getBoundingClientRect().right - limitMenu().getBoundingClientRect().right) < 1,
  'the limit closes the row, in the same place as the buttons that replace it');
  check(getComputedStyle(limitInfo()).opacity === '1' && getComputedStyle(limitMenu()).opacity === '0'
    && getComputedStyle(limitBadge()).pointerEvents === 'none' && !limitBadge().hasAttribute('title'),
  'at rest the limit shows, its buttons stay hidden and clicks reach the row');
  limitMenu().focus();
  // A fixed delay raced the opacity transition on slow macOS runners.
  await Promise.allSettled(limitRow.getAnimations({ subtree: true }).map(animation => animation.finished));
  check(limitRow.matches(':focus-within') && getComputedStyle(limitInfo()).opacity === '0'
    && getComputedStyle(limitMenu()).opacity === '1', 'hovering or focusing the row trades the limit for its buttons');
  limitMenu().blur();
  const insiders = ['ana', 'bia', 'caio'].map(id => ({ id, clientId: id, nickname: id, status: 'ONLINE', joinedAt: 1, sessionId: `${id}:device` }));
  for (const member of insiders) {
    participantManager.addUser(member);
    participantManager.updateVoiceState({
      sessionId: member.sessionId, userId: member.id, channelId: 'voice', isMuted: false, isDeafened: false, serverMuted: false,
      serverDeafened: false, isSpeaking: false, isCameraOn: false, isScreenSharing: false, isSharingScreenAudio: false,
    });
  }
  view.renderChannels();
  const overCount = limitBadge()?.querySelector('.voice-user-limit-count');
  check(limitBadge()?.textContent === '0302' && limitBadge().classList.contains('voice-user-limit--over')
    && getComputedStyle(overCount).color === 'rgb(242, 63, 67)'
    && getComputedStyle(limitBadge().querySelector('.voice-user-limit-max')).color !== getComputedStyle(overCount).color,
  'a room above its limit shows the count in red');
  check(limitBadge().getAttribute('aria-label') === t('main.voiceUserLimitExceeded', { count: 3, limit: 2 }), 'the badge is named for assistive technology');
  // Whoever may not exceed the limit is told the room is full before anything is sent.
  const { sessionManager } = await import('/core/SessionManager.ts');
  const originalGetActive = sessionManager.getActive;
  sessionManager.getActive = () => ({ key: 'server', serverStore: store, participants: participantManager });
  store.setCategories([{ ...category, isPrivate: false, allowedRoleIds: [] }, destination]);
  store.myPermissions = 546576;
  view.renderChannels();
  const requestsBeforeFull = requests.length;
  root.querySelector('.channel-item[data-channel-id="voice"]').click();
  await flush();
  check(requests.length === requestsBeforeFull && [...document.querySelectorAll('.chat-copy-toast')]
    .some(toast => toast.textContent.includes(t('protocolError.channelFull'))),
  'a full room turns away whoever may not exceed its limit, keeping their current call');
  store.myPermissions = details.myPermissions;
  store.setCategories(details.categories);
  sessionManager.getActive = originalGetActive;
  view.renderChannels();
  for (const member of insiders) participantManager.removeUser(member.sessionId);

  // Channel settings take the limit in an open field: blank removes it, anything else must be 1 to 99.
  edit.open('voice');
  check(field('#input-channel-user-limit')?.value === '2' && field('#input-channel-user-limit').type === 'text',
    'a limited voice room edits its limit in an open text field, without a native spinner');
  change('#input-channel-user-limit', '150');
  const beforeInvalidLimit = requests.length;
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.length === beforeInvalidLimit && field('#input-channel-user-limit').getAttribute('aria-invalid') === 'true'
    && document.querySelector('.chat-copy-toast-label')?.textContent === t('channelModal.userLimitInvalid', { max: 99 }),
  'an out-of-range limit is refused with a toast before anything is sent');
  change('#input-channel-user-limit', '');
  field('#form-edit-channel').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  check(requests.at(-1).type === 'CHANNEL_UPDATE' && requests.at(-1).payload.maxParticipants === 0, 'clearing the field removes the limit');
  for (const id of ['afk', 'text']) {
    edit.open(id);
    check(field('#input-channel-name') && !field('#input-channel-user-limit'), `${id} has no user limit field`);
    edit.close();
  }

  // The AFK room is a moon without a limit, joined by nobody on purpose and never deleted from the list.
  check(root.querySelector('.channel-item[data-channel-id="afk"] .channel-icon')?.textContent === 'bedtime'
    && !root.querySelector('.channel-item[data-channel-id="afk"] .voice-user-limit'), 'the AFK room is drawn as a moon, without a limit');
  const requestsBeforeAfk = requests.length;
  root.querySelector('.channel-item[data-channel-id="afk"]').click();
  await flush();
  check(requests.length === requestsBeforeAfk && [...document.querySelectorAll('.chat-copy-toast')]
    .some(toast => toast.textContent.includes(t('afk.joinBlocked'))), 'clicking the AFK room explains instead of joining');
  view.channels.openChannelMenu('afk', 10, 10);
  check(menuItems().some(item => menuLabel(item) === t('afk.deleteDisabled') && item.disabled)
    && !menuItems().some(item => menuLabel(item) === t('main.deleteChannel')), 'the AFK room is not deleted from the channel list');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  view.channels.openChannelMenu('voice', 10, 10);
  check(menuItems().some(item => menuLabel(item) === t('main.deleteChannel') && !item.disabled), 'other rooms are still deleted from the list');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  {
    // Deleting waits for the server: a refusal is explained and the call in the room goes on.
    const { voiceStore } = await import('/stores/voiceStore.ts');
    const deletions = [];
    let refuse = true;
    const previousRequest = client.sendRequest;
    client.sendRequest = async (type, payload) => {
      if (type !== 'CHANNEL_DELETE') return previousRequest(type, payload);
      deletions.push(payload.channelId);
      if (refuse) throw new Error('Controlled delete refusal');
      return { channelId: payload.channelId };
    };
    const deleteVoiceRoom = async () => {
      view.channels.openChannelMenu('voice', 10, 10);
      menuItems().find(item => menuLabel(item) === t('main.deleteChannel')).click();
      await flush();
      field('[data-action="confirm"]').click();
      await flush();
    };
    voiceStore.setChannel('voice');
    try {
      await deleteVoiceRoom();
      check(deletions.join() === 'voice' && voiceStore.currentVoiceChannelId === 'voice'
        && [...document.querySelectorAll('.chat-copy-toast')].some(toast => toast.textContent.includes('Controlled delete refusal')),
      'a refused deletion is explained and the call in that room goes on');
      refuse = false;
      await deleteVoiceRoom();
      check(deletions.join() === 'voice,voice' && voiceStore.currentVoiceChannelId === 'voice',
        'an accepted deletion leaves the call to the server, which takes everyone out of the room');
    } finally {
      client.sendRequest = previousRequest;
      voiceStore.setChannel(null);
      document.querySelectorAll('.chat-copy-toast').forEach(toast => toast.remove());
    }
  }
  store.setServerDetails(details, user);
  view.renderChannels();

  {
    // Channel links: copied from the channel menu, opened by the server view on screen.
    const [{ sessionManager }, { connectionStore }, { requestChannelOpen, takeChannelRequest }, { serverInviteFromLink }, { voiceStore }] = await Promise.all([
      import('/core/SessionManager.ts'), import('/stores/connectionStore.ts'), import('/core/serverLinks.ts'),
      import('/@id/@monky/client-core'), import('/stores/voiceStore.ts'),
    ]);
    const serverKey = `302a300506032b6570032100${'ab'.repeat(32)}`;
    const saved = { host: '203.0.113.7', port: 3000, name: 'Server', lastConnected: 1, password: 'fixture-only-password', serverKey };
    connectionStore.savedServers.push(saved);
    const original = { getActive: sessionManager.getActive, getActiveKey: sessionManager.getActiveKey, isHome: sessionManager.isHome };
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { copied = value; } } });
    sessionManager.getActive = () => ({ key: 'server', client: { getHttpBaseUrl: () => 'http://203.0.113.7:3000' }, serverStore: store, participants: participantManager });
    sessionManager.getActiveKey = () => 'server';
    sessionManager.isHome = () => false;
    try {
      view.channels.openChannelMenu('text', 10, 10);
      const copyLink = menuItems().find(item => menuLabel(item) === t('channelMenu.copyLink'));
      check(copyLink && !copyLink.disabled, 'every channel offers to copy its link');
      copyLink.click();
      await flush();
      const invite = serverInviteFromLink(copied);
      check(invite?.channelId === 'text' && invite.host === saved.host && invite.port === saved.port && invite.name === details.name
        && invite.serverKey === serverKey && !Object.hasOwn(invite, 'password'),
      'the copied link names the channel, the server and its pinned key, never the password');
      check(document.querySelector('.chat-copy-toast-label')?.textContent === t('channelMenu.linkCopied'), 'copying confirms with the shared toast');

      // This view binds only its sidebar; the app routes `navigation.channel_requested` here.
      const open = (sessionKey, channelId) => { requestChannelOpen(sessionKey, channelId); view.openRequestedChannel(); };
      const requestsBefore = requests.length;
      open('server', 'voice');
      check(view.activeContentView === 'stage' && view.viewedVoiceChannelId === 'voice' && !voiceStore.currentVoiceChannelId
        && requests.length === requestsBefore, 'a voice room link shows the room without joining the call');
      check(takeChannelRequest('server') === null, 'the request is handed over once');

      open('server', 'gone');
      check([...document.querySelectorAll('.chat-copy-toast')].some(toast => toast.textContent.includes(t('channelLink.unavailable'))),
        'a channel that is gone or hidden is explained the same way');

      open('elsewhere', 'text');
      check(view.viewedVoiceChannelId === 'voice' && takeChannelRequest('elsewhere') === null,
        'a link for another server neither opens here nor waits to surface on a later visit');
    } finally {
      Object.assign(sessionManager, original);
      if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
      else delete navigator.clipboard;
      connectionStore.savedServers.splice(connectionStore.savedServers.indexOf(saved), 1);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.querySelectorAll('.chat-copy-toast').forEach(toast => toast.remove());
    }
  }

  // Reordering is a pointer drag: synthetic pointer events drive its real handlers,
  // aimed through elementFromPoint like a user would.
  const pointAt = (element, yRatio = 0.5) => {
    const box = element.getBoundingClientRect();
    const point = { clientX: Math.round(box.left + Math.min(80, box.width / 2)), clientY: Math.round(box.top + box.height * yRatio) };
    const hit = document.elementFromPoint(point.clientX, point.clientY);
    check(hit === element || element.contains(hit), `pointer target is covered by ${hit?.outerHTML.slice(0, 160)}`);
    return point;
  };
  const mouse = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  const pressPointer = handle => {
    const start = pointAt(handle);
    handle.dispatchEvent(new PointerEvent('pointerdown', { ...mouse, button: 0, buttons: 1, ...start }));
    // The drag starts only past its 6 px threshold.
    window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: -1, buttons: 1,
      clientX: start.clientX + 7, clientY: start.clientY + 7 }));
  };
  const movePointerTo = point => window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: -1, buttons: 1, ...point }));
  const releasePointer = point => window.dispatchEvent(new PointerEvent('pointerup', { ...mouse, button: 0, ...point }));

  // The creation form opened from the sidebar menu above is still showing; a user
  // closes it before dragging, otherwise it covers the sidebar.
  field('.create-channel-modal #modal-close')?.click();
  const looseChannel = root.querySelector('.channel-item[data-channel-id="loose"]');
  const destinationTitle = root.querySelector('[data-category-id="destination"] > .category-title');
  pressPointer(looseChannel);
  check(root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active'),
    'channel dragging reveals category drop surfaces');
  const destinationPoint = pointAt(destinationTitle);
  movePointerTo(destinationPoint);
  check(destinationTitle.classList.contains('channel-category-drop-target'),
    'destination category uses the highlighted move target');
  check(!destinationTitle.nextElementSibling.classList.contains('channel-category-drop-target'),
    'highlighting a category title does not outline its channel list');
  releasePointer(destinationPoint);
  await flush();
  check(requests.some(({ type, payload }) =>
    type === 'CHANNEL_UPDATE' && payload.channelId === 'loose' && payload.categoryId === destination.id),
  'a channel can move into another category');
  const destinationOrder = requests.findLast(({ type }) => type === 'CHANNEL_REORDER')?.payload.orderedIds ?? [];
  check(destinationOrder.length === 1 && destinationOrder[0] === 'loose',
    'reordering the sidebar excludes forum threads from the payload');
  check(!root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active'),
    'releasing the pointer ends the channel drag');

  store.setServerDetails({ ...details, channels: details.channels.filter(item => item.id !== 'loose') }, user);
  view.renderChannels();
  const uncategorizedList = root.querySelector('[data-category-channels=""]');
  const uncategorizedDropzone = root.querySelector('[data-category-dropzone=""]');
  check(uncategorizedList && !uncategorizedList.querySelector('.channel-item'),
    'the uncategorized destination remains mounted when empty');
  check(getComputedStyle(uncategorizedDropzone).display === 'none',
    'the empty uncategorized destination stays out of the normal layout');
  const groupedChannel = root.querySelector('.channel-item[data-channel-id="voice"]');
  check(store.myPermissions === permissions, 'management permission survives the empty destination fixture');
  check(groupedChannel.classList.contains('channel-reorder-handle'),
    'channels retain their pointer reorder handle after the sidebar rerenders');
  pressPointer(groupedChannel);
  check(root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active'),
    'dragging from a category activates move-outside surfaces');
  check(getComputedStyle(uncategorizedDropzone).display === 'flex',
    'dragging makes the move-outside destination visible');
  const firstCategoryTop = root.querySelector('[data-category-id="category"]').getBoundingClientRect().top;
  check(firstCategoryTop >= uncategorizedDropzone.getBoundingClientRect().bottom,
    'the move-outside destination occupies layout space above existing categories');
  const siblingChannel = root.querySelector('.channel-item[data-channel-id="text"]');
  movePointerTo(pointAt(siblingChannel, 0.25));
  check(siblingChannel.classList.contains('channel-drop-before') &&
    !siblingChannel.closest('[data-category-channels]').classList.contains('channel-category-drop-target'),
  'hovering a channel shows only the insertion line, without outlining the category body');
  const outsidePoint = pointAt(uncategorizedDropzone);
  movePointerTo(outsidePoint);
  check(uncategorizedDropzone.classList.contains('channel-category-drop-target') && !siblingChannel.classList.contains('channel-drop-before'),
    'move-outside destination uses the highlighted move target');
  releasePointer(outsidePoint);
  await flush();
  check(requests.some(({ type, payload }) =>
    type === 'CHANNEL_UPDATE' && payload.channelId === 'voice' && payload.categoryId === null),
  'a channel can move outside every category');
  check(getComputedStyle(uncategorizedDropzone).display === 'none',
    'move-outside destination hides again after dragging');

  // Escape ends a drag where it is: the marks go and the release that follows moves nothing (R-SHELL-12).
  const requestsBeforeEscape = requests.length;
  const escapedChannel = root.querySelector('.channel-item[data-channel-id="text"]');
  pressPointer(escapedChannel);
  movePointerTo(pointAt(uncategorizedDropzone));
  check(uncategorizedDropzone.classList.contains('channel-category-drop-target'), 'the drag aims at a destination before Escape');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  document.body.dispatchEvent(escape);
  check(escape.defaultPrevented && !root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active')
    && !root.querySelector('.channel-dragging, .channel-category-drop-target, .channel-drop-before, .channel-drop-after'),
  'Escape cancels the channel drag and clears its marks');
  movePointerTo(outsidePoint);
  check(!root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active'),
    'a cancelled drag does not start again while the button is still held');
  releasePointer(outsidePoint);
  await flush();
  check(requests.length === requestsBeforeEscape, 'releasing after Escape moves nothing');

  // A mouse button held for push-to-talk turns the left press and release into moves (R-SHELL-12).
  const SIDE = 8;
  const requestsBeforeChord = requests.length;
  const chorded = root.querySelector('.channel-item[data-channel-id="text"]');
  const chordStart = pointAt(chorded);
  chorded.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: 0, buttons: 1 | SIDE, ...chordStart }));
  window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: -1, buttons: 1 | SIDE,
    clientX: chordStart.clientX + 7, clientY: chordStart.clientY + 7 }));
  check(root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active'),
    'a left press made while another button is held starts the drag');
  const chordTarget = pointAt(uncategorizedDropzone);
  window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: -1, buttons: 1 | SIDE, ...chordTarget }));
  window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: 0, buttons: SIDE, ...chordTarget }));
  await flush();
  check(!root.querySelector('#channel-categories-list').classList.contains('channel-reorder-active')
    && requests.slice(requestsBeforeChord).some(({ type, payload }) =>
      type === 'CHANNEL_UPDATE' && payload.channelId === 'text' && payload.categoryId === null),
  'letting go of the left button drops at once, though the other button is still held');
  window.dispatchEvent(new PointerEvent('pointerup', { ...mouse, button: 3, buttons: 0, ...chordTarget }));

  const off = appEvents.on('server.updated', () => view.renderChannels());
  root.querySelector('[data-collapse-category="category"]').click();
  check(store.isCategoryCollapsed('category'), 'pointer collapses and persists');
  const another = new stores.ServerStore();
  another.setServerDetails(details, { ...user, id: 'another' });
  check(!another.isCategoryCollapsed('category'), 'collapse is scoped to identity');
  another.setServerDetails({ ...details, id: 'another-server' }, user);
  check(!another.isCategoryCollapsed('category'), 'collapse is scoped to server');
  another.setServerDetails(details, user);
  check(another.isCategoryCollapsed('category'), 'collapse survives store recreation');
  create.close();
  edit.close();
  categoryModal.close();
  requests.length = 0;
  window.categoryTestRequests = requests;
  window.openChannelSettingsProbe = () => {
    document.querySelectorAll('.chat-copy-toast').forEach(toast => toast.remove());
    edit.open('text');
  };
  window.categoryTestMouseEvents = [];
  for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
    document.addEventListener(type, event => {
      window.categoryTestMouseEvents.push({
        type,
        x: event.clientX,
        y: event.clientY,
        target: event.target?.className ?? event.target?.tagName,
        closing: event.target?.getAttribute?.('data-ui-closing'),
        html: event.target?.outerHTML?.slice(0, 200),
      });
    }, true);
  }
  root.querySelector('[data-collapse-category="category"]').focus();
  // A server with the shared root interleaves loose channels with categories;
  // `adjacent` puts the two categories next to each other.
  window.categoryTreeFixture = (adjacent = false) => {
    document.querySelectorAll('.modal-backdrop').forEach(element => element.remove());
    requests.length = 0;
    if (store.isCategoryCollapsed('category')) store.toggleCategoryCollapsed('category');
    store.setServerDetails({
      ...details,
      protocol: { version: 36, minimumVersion: 35, features: ['channel-tree-order'] },
      categories: [{ ...category, position: 0 }, { ...destination, position: 2 }],
      channels: [channel('voice', 'VOICE', category.id), channel('text', 'TEXT', category.id),
        { ...channel('loose', 'TEXT', null), position: adjacent ? 3 : 1 }, { ...channel('tail', 'TEXT', null), position: adjacent ? 4 : 3 }],
    }, user);
    view.renderChannels();
    return [...document.querySelectorAll('#channel-categories-list > *')].map(element =>
      `${element.classList.contains('channel-tree-end-dropzone') ? 'end' : element.matches('[data-root-gap]') ? 'gap' : element.dataset.categoryId}:` +
      [...element.querySelectorAll('.channel-item')].map(item => item.dataset.channelId).join('|'));
  };
  window.categoryTouchScrollFixture = () => {
    window.categoryTreeFixture();
    store.setServerDetails({ ...store.serverDetails, channels: [...store.serverDetails.channels,
      ...Array.from({ length: 20 }, (_, index) => ({ ...channel(`scroll-${index}`, 'TEXT', category.id), position: index + 10 })),
    ] }, user);
    view.renderChannels();
    list.style.height = '260px';
    list.style.flex = 'none';
    list.scrollTop = 0;
    const bounds = list.getBoundingClientRect();
    const items = [...list.querySelectorAll('.channel-reorder-handle')].filter(item => {
      const box = item.getBoundingClientRect();
      return box.top >= bounds.top + 16 && box.bottom <= bounds.bottom - 16;
    });
    const box = items.at(-1)?.getBoundingClientRect();
    if (!box || list.scrollHeight <= list.clientHeight) throw new Error('The channel touch fixture must overflow with a visible handle');
    return { x: Math.round(box.left + 60), y: Math.round(box.top + box.height / 2) };
  };
  // Kept for the real key event dispatched from Electron after returning.
  window.categoryTestCleanup = () => { off(); view.destroy(); };
  // A background event redrawing the row being dragged, as a voice or unread update would (R-SHELL-12).
  window.categoryRenameChannel = (id, name) => {
    store.setServerDetails({ ...store.serverDetails, channels: store.serverDetails.channels
      .map(item => item.id === id ? { ...item, name } : item) }, user);
    view.renderChannels();
  };
}
