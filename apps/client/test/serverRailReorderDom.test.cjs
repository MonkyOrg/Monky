const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const { test } = require('node:test');
  const assert = require('node:assert/strict');
  test('the server rail reorders every server with a real pointer drag, including the connected one', { timeout: 120000 }, async () => {
    const profile = path.join(root, 'dist-test', `rail-reorder-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_RAIL_REORDER_PROFILE: profile };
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
  app.setPath('userData', process.env.MONKY_RAIL_REORDER_PROFILE);
  app.on('window-all-closed', () => {});
  let vite, browser, timeout;
  const finish = async (code) => {
    clearTimeout(timeout);
    if (browser && !browser.isDestroyed()) browser.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    timeout = setTimeout(() => { console.error('Rail reorder DOM timeout'); void finish(1); }, 90000);
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(root, 'vite.config.ts'), logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
      plugins: [{
        name: 'rail-reorder-regression',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__rail__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles/theme.css"></head>' +
              '<body><div class="server-rail" id="server-rail" style="height: 560px"></div></body></html>');
          });
        },
      }],
    });
    await new Promise((resolve, reject) => {
      vite.httpServer.once('error', reject);
      vite.httpServer.listen(0, '127.0.0.1', resolve);
    });
    // Not fullscreenable, the test window never takes the screen: its page still goes to the whole screen in its viewport.
    browser = new BrowserWindow({ show: false, width: 1100, height: 700, fullscreenable: false, webPreferences: {
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true,
    } });
    const evaluate = (code) => browser.webContents.executeJavaScript(code, true);
    const touch = (type, point) => browser.webContents.debugger.sendCommand('Input.dispatchTouchEvent', {
      type, touchPoints: point ? [{ x: point.x, y: point.y }] : [],
    });
    const frames = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    // Chromium delivers mouse moves aligned to animation frames, so on a slow
    // runner they can still be queued when the next script runs: wait for the
    // effect instead of assuming it after a fixed delay.
    const waitFor = async (expression, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await evaluate(expression)) return true;
        await frames();
      }
      return false;
    };
    const center = (selector) => evaluate(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2), bottom: Math.round(box.bottom) };
    })()`);
    // Real Chromium input: the same path a user's mouse takes, not synthetic DOM events.
    const drag = async (from, to, midway, beforeRelease) => {
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...from });
      await new Promise(resolve => setTimeout(resolve, 20));
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...from });
      for (let step = 1; step <= 10; step++) {
        browser.webContents.sendInputEvent({
          type: 'mouseMove', modifiers: ['leftButtonDown'],
          x: Math.round(from.x + (to.x - from.x) * step / 10), y: Math.round(from.y + (to.y - from.y) * step / 10),
        });
        await new Promise(resolve => setTimeout(resolve, 15));
        if (step === 5 && midway) await midway();
      }
      if (beforeRelease) {
        await frames();
        await beforeRelease();
      }
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...to });
      await waitFor(`!document.querySelector('.server-rail--dragging')`);
      await new Promise(resolve => setTimeout(resolve, 60));
      await frames();
    };
    try {
      await browser.loadURL(`http://127.0.0.1:${vite.httpServer.address().port}/__rail__`);
      // Set explicitly: CI runners may report reduced motion on their own,
      // which would skip the folder animations checked below.
      browser.webContents.debugger.attach('1.3');
      const motion = (value) => browser.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }],
      });
      await motion('no-preference');
      await emulateViewport(browser.webContents, 1600, 900, { mobile: false });
      const setup = await evaluate(`(${setupRail.toString()})().then(() => null).catch(error => ({ failure: error.stack || String(error) }))`);
      if (setup?.failure) throw new Error(setup.failure);
      await installReorderClock(browser.webContents);
      const order = () => evaluate('window.railOrder()');
      const check = async (condition, message) => {
        if (!condition) throw new Error(`${message}: ${JSON.stringify(await evaluate('window.railState()'))}`);
      };

      await check(JSON.stringify(await order()) === '[5101,5102,5103]', 'fixture starts in saved order');
      await check(await evaluate(`(() => {
        const icon = document.querySelector('.server-rail-item.active[data-port="5101"] img');
        return !!icon && icon.getAttribute('draggable') === 'false' && getComputedStyle(icon).webkitUserDrag === 'none';
      })()`), 'the connected server shows its icon, which is never dragged as an image');

      // The connected server, dragged by its icon to the end, while background
      // activity repaints the rail mid-drag.
      const connected = await center('.server-rail-item.active[data-port="5101"] img');
      const last = await center('.server-rail-item[data-port="5103"]');
      await drag(connected, { x: last.x, y: last.bottom - 4 }, async () => {
        await check(await waitFor(`!!document.querySelector('.server-rail--dragging')`), 'the drag starts before the repaint');
        // The rail, not the item, keeps the pointer: a repaint replaces every item (R-SHELL-12).
        const repaint = await evaluate(`(() => {
          const rail = document.querySelector('#server-rail');
          const before = rail.querySelector('.server-rail-item[data-port="5101"]');
          const held = rail.hasPointerCapture(1);
          window.repaintRail('#36c');
          const replaced = rail.querySelector('.server-rail-item[data-port="5101"]') !== before;
          return { held, replaced, stillHeld: rail.hasPointerCapture(1) };
        })()`);
        await check(repaint.held && repaint.replaced && repaint.stillHeld, `the rail keeps the pointer through a repaint ${JSON.stringify(repaint)}`);
        await frames();
        await check(await evaluate(`!!document.querySelector('.server-rail--dragging .server-rail-item.dragging[data-port="5101"]')`),
          'a repaint during the drag keeps the dragged server marked');
      });
      await check(JSON.stringify(await order()) === '[5102,5103,5101]', 'the connected server moves to the end');
      await check(await evaluate('window.connectCalls === 0'), 'releasing a drag never opens the dragged server');
      await check(await evaluate(`!document.querySelector('.server-rail--dragging, .dragging, .server-rail-drop-zone.active')`),
        'drag styling is cleared after the drop');

      // An offline server without an icon goes to the top.
      const offline = await center('.server-rail-item[data-port="5103"]');
      const first = await center('.server-rail-item[data-port="5102"]');
      await drag(offline, { x: first.x, y: first.y - 12 });
      await check(JSON.stringify(await order()) === '[5103,5102,5101]', 'any server can be moved above the others');

      // A short press is still a click, not a drag.
      const click = await center('.server-rail-item[data-port="5102"] .server-rail-avatar');
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...click });
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...click });
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...click });
      await frames();
      await new Promise(resolve => setTimeout(resolve, 30));
      await check(await evaluate('window.connectCalls === 1'), 'a plain click still opens the server');
      await check(JSON.stringify(await order()) === '[5103,5102,5101]', 'a plain click does not reorder');

      // Escape cancels a drag, and releasing afterwards over the server it started on
      // neither moves nor opens it: that click belongs to the drag (R-SHELL-12).
      const held = await center('.server-rail-item[data-port="5102"] .server-rail-avatar');
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...held });
      await new Promise(resolve => setTimeout(resolve, 20));
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...held });
      browser.webContents.sendInputEvent({ type: 'mouseMove', modifiers: ['leftButtonDown'], x: held.x, y: held.y + 40 });
      await check(await waitFor(`!!document.querySelector('.server-rail--dragging')`), 'the held server is dragged');
      await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await check(await evaluate(`!document.querySelector('.server-rail--dragging, .dragging, .server-rail-drop-zone.active, .combine-target, .drag-over')
        && !document.querySelector('#server-rail').hasPointerCapture(1)`), 'Escape cancels the drag and lets the pointer go');
      browser.webContents.sendInputEvent({ type: 'mouseMove', modifiers: ['leftButtonDown'], ...held });
      await frames();
      await check(await evaluate(`!document.querySelector('.server-rail--dragging')`), 'a cancelled press does not drag again');
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...held });
      await frames();
      await new Promise(resolve => setTimeout(resolve, 30));
      await check(await evaluate('window.connectCalls === 1'), 'releasing a cancelled drag over its server does not open it');
      await check(JSON.stringify(await order()) === '[5103,5102,5101]', 'a cancelled drag moves nothing');

      // Moving before the hold leaves the finger free to scroll.
      await check(await evaluate(`(() => {
        const item = document.querySelector('.server-rail-item[data-port="5102"]');
        const box = item.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
        const touch = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true };
        item.dispatchEvent(new PointerEvent('pointerdown', { ...touch, button: 0, buttons: 1, ...at }));
        window.dispatchEvent(new PointerEvent('pointermove', { ...touch, buttons: 1, clientX: at.clientX, clientY: at.clientY + 30 }));
        const dragged = !!document.querySelector('.server-rail--dragging');
        window.dispatchEvent(new PointerEvent('pointercancel', { ...touch, clientX: at.clientX, clientY: at.clientY + 30 }));
        return !dragged;
      })()`), 'a touch on the rail does not start a reorder');

      // Like Discord: holding a server over the middle of another previews a
      // folder and dropping it there groups both, in place of the target.
      const connectedAgain = await center('.server-rail-item[data-port="5101"]');
      const groupTarget = await center('.server-rail-item[data-port="5102"]');
      await drag(connectedAgain, groupTarget, null, async () => {
        await check(await waitFor(`!!document.querySelector('.server-rail-item.combine-target[data-port="5102"]')`),
          'the target previews the folder while hovered');
        // A probe answer that changes a status while the server is held paints the dot in
        // place: rebuilding the rail would drop the folder preview the person is aiming at.
        await evaluate(`window.probeOnline('c.test')`);
        await check(await evaluate(`document.querySelector('.server-rail-item[data-port="5103"] .server-rail-status-dot')?.dataset.status === 'online'`),
          'a probe answer during a drag shows the new status');
        await check(await evaluate(`!!document.querySelector('.server-rail-item.combine-target[data-port="5102"]')`),
          'a probe answer during a drag keeps the folder preview');
      });
      await check(JSON.stringify(await order()) === '[5103,"folder:5102","folder:5101"]', 'dropping on a server creates a folder with both');
      const animated = await evaluate('window.animatedFolders');
      await check(animated > 0, `the new folder opens with the slide animation, not abruptly (${animated} animations)`);
      await check(await evaluate(`document.querySelector('.server-rail-folder:not(.collapsed) .server-rail-folder-header')?.getAttribute('aria-label') === 'b.test, a.test'`),
        'an unnamed folder is labelled after its servers');

      // Near an edge the line shows instead and nothing is grouped.
      const loose = await center('.server-rail-item[data-port="5103"]');
      const folderTile = await evaluate(`(() => {
        const box = document.querySelector('.server-rail-folder-header').getBoundingClientRect();
        return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2), bottom: Math.round(box.bottom) };
      })()`);
      await drag(loose, folderTile, null, async () => {
        await check(await waitFor(`!!document.querySelector('.server-rail-folder-header.drag-over')`), 'the folder highlights while a server is held over it');
      });
      await check(JSON.stringify(await order()) === '["folder:5102","folder:5101","folder:5103"]', 'dropping on a folder adds the server to it');

      // Settings: name and colour.
      await evaluate(`window.openFolderSettings()`);
      await check(await waitFor(`!!document.querySelector('.folder-settings-modal')`), 'folder settings open');
      await evaluate(`Promise.all(document.querySelector('.folder-settings-modal')
        .getAnimations().map(animation => animation.finished)).then(() => null)`);
      await evaluate(`(() => {
        const input = document.querySelector('#folder-settings-name');
        input.value = 'Amigos';
        document.querySelector('[data-folder-color="#e91e63"]').click();
      })()`);
      await check(await evaluate(`document.querySelector('[data-folder-color="#e91e63"]').getAttribute('aria-checked') === 'true'`), 'the chosen colour is selected');
      const done = await center('[data-folder-settings-done]');
      browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...done });
      browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...done });
      await check(await waitFor(`window.folderState()?.name === 'Amigos' && window.folderState()?.color === '#e91e63'`), 'Done saves the name and colour');
      await check(await evaluate(`document.querySelector('.server-rail-folder').style.getPropertyValue('--folder-color') === '#e91e63'`), 'the rail paints the folder colour');

      // Collapsed, the folder becomes a tile with its servers in miniature.
      await evaluate(`window.collapseAll()`);
      await check(await waitFor(`document.querySelectorAll('.server-rail-folder.collapsed .server-rail-folder-mini').length === 3`), 'a collapsed folder shows its servers in miniature');
      await check(await evaluate(`(() => { const minis = [...document.querySelectorAll('.server-rail-folder-mini')]; const style = mini => getComputedStyle(mini); return minis.every(mini => mini.getBoundingClientRect().width === 19) && style(minis[0]).borderTopLeftRadius === '14px' && style(minis[0]).borderBottomRightRadius === '4px' && style(minis[1]).borderTopRightRadius === '14px' && style(minis[2]).borderBottomLeftRadius === '14px' && style(minis[2]).borderTopRightRadius === '4px'; })()`),
        'miniatures follow the tile corner outside and are squarer inside, like Discord');
      // Opening and closing slide the servers in and out instead of snapping.
      const clickAt = async (point) => {
        browser.webContents.sendInputEvent({ type: 'mouseMove', ...point });
        browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
        browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
        await frames();
      };
      const children = `document.querySelector('.server-rail-folder-children')`;
      await clickAt(await center('.server-rail-folder-header'));
      await check(await waitFor(`!`+children+`.hidden && `+children+`.getAnimations().length > 0`), 'opening a folder animates its servers in');
      await check(await waitFor(`!`+children+`.hidden && `+children+`.getAnimations().length === 0 && `+children+`.getBoundingClientRect().height > 80`),
        'the opened folder settles at full height');
      await clickAt(await center('.server-rail-folder-header'));
      await check(await evaluate(`!`+children+`.hidden && document.querySelector('.server-rail-folder--closing') && `+children+`.getAnimations().length > 0`),
        'closing keeps the servers and tint visible while they slide out');
      await check(await waitFor(``+children+`.hidden && !document.querySelector('.server-rail-folder--closing')`), 'the closed folder hides its servers when done');
      await clickAt(await center('.server-rail-folder-header'));
      await check(await waitFor(`!`+children+`.hidden && `+children+`.getAnimations().length === 0`), 'the folder opens again');

      // Icons morph from a circle into a rounded square, and the picture follows the shape.
      await check(await evaluate(`[...document.querySelectorAll('.server-rail-avatar > img')].every(img => getComputedStyle(img).clipPath === 'none')`),
        'server pictures are not clipped to a fixed circle');
      const hoverTarget = await center('.server-rail-item[data-port="5102"] .server-rail-avatar');
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...hoverTarget });
      await check(await waitFor(`getComputedStyle(document.querySelector('.server-rail-item[data-port="5102"] .server-rail-avatar')).borderRadius === '16px'`),
        'hovering a server rounds it into a square');
      browser.webContents.sendInputEvent({ type: 'mouseMove', x: 300, y: 300 });
      await check(await waitFor(`getComputedStyle(document.querySelector('.server-rail-item[data-port="5102"] .server-rail-avatar')).borderRadius === '50%'`),
        'leaving it turns it back into a circle');

      // With reduced motion the folder opens and closes at once, without sliding.
      await motion('reduce');
      await clickAt(await center('.server-rail-folder-header'));
      await check(await evaluate(children + `.hidden && ` + children + `.getAnimations().length === 0 && !document.querySelector('.server-rail-folder--closing')`),
        'with reduced motion the folder closes at once');
      await clickAt(await center('.server-rail-folder-header'));
      await check(await evaluate(`!`+children+`.hidden && `+children+`.getAnimations().length === 0`),
        'with reduced motion the folder opens at once');
      await motion('no-preference');

      // Dragging servers out until one is left dissolves the folder.
      const leaving = await center('.server-rail-item[data-port="5103"]');
      const top = await center('.server-rail-folder-header');
      await drag(leaving, { x: top.x, y: top.y - 26 });
      await check(JSON.stringify(await order()) === '[5103,"folder:5102","folder:5101"]', 'a server can leave the folder');
      const leavingToo = await center('.server-rail-item[data-port="5101"]');
      const head = await center('.server-rail-item[data-port="5103"]');
      await drag(leavingToo, { x: head.x, y: head.y - 22 });
      await check(JSON.stringify(await order()) === '[5101,5103,5102]', 'a folder left with one server gives way to it');
      await check(await evaluate(`!document.querySelector('.server-rail-folder')`), 'no empty or single-server folder remains');
      // A mouse button held for push-to-talk turns the left press and release into moves (R-SHELL-12).
      const chord = await evaluate(`(() => {
        const SIDE = 8;
        const mouse = { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true };
        const center = port => {
          const box = document.querySelector('.server-rail-item[data-port="' + port + '"]').getBoundingClientRect();
          return { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
        };
        const start = center(5102);
        const head = center(5101);
        const target = { clientX: head.clientX, clientY: head.clientY - 22 };
        document.querySelector('.server-rail-item[data-port="5102"]')
          .dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: 0, buttons: 1 | SIDE, ...start }));
        window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: -1, buttons: 1 | SIDE, clientX: start.clientX, clientY: start.clientY - 10 }));
        const dragged = !!document.querySelector('.server-rail--dragging .server-rail-item.dragging[data-port="5102"]');
        window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: -1, buttons: 1 | SIDE, ...target }));
        window.dispatchEvent(new PointerEvent('pointermove', { ...mouse, button: 0, buttons: SIDE, ...target }));
        const droppedAtOnce = !document.querySelector('.server-rail--dragging');
        window.dispatchEvent(new PointerEvent('pointerup', { ...mouse, button: 3, buttons: 0, ...target }));
        return { dragged, droppedAtOnce, order: window.railOrder() };
      })()`);
      await check(chord.dragged && chord.droppedAtOnce && JSON.stringify(chord.order) === '[5102,5101,5103]',
        `with another button held, the left press drags and its release drops at once ${JSON.stringify(chord)}`);
      // The live icon is a file the server stores or nothing: the rail never points at a local file (R-COMMUNITY-11).
      await evaluate(`window.setLiveIcon('file:///C:/Windows/win.ini')`);
      await check(await evaluate(`!document.querySelector('#server-rail img[src^="file:"]')
        && !!document.querySelector('.server-rail-item[data-port="5101"] .server-rail-avatar')`), 'a live icon in no server format is not drawn');
      // The Discord button can be turned off: its rail button follows the setting at once.
      const discordButtonWith = (enabled) => evaluate(`import('/stores/settingsStore.ts').then(({ settingsStore }) => {
        settingsStore.discordWebEnabled = ${enabled};
        settingsStore.save();
        return !!document.querySelector('#server-rail-discord');
      })`);
      await check(await evaluate(`!!document.querySelector('#server-rail-discord')`), 'the Discord button is in the rail by default');
      await check(!(await discordButtonWith(false)), 'turned off, the Discord button leaves the rail');
      await check(await discordButtonWith(true), 'turned back on, the Discord button returns to the rail');
      // The Discord button shows the whole of Discord, with its own server list, in Monky's main area.
      // Monky's rail keeps its width and stays in use beside it.
      const railWidth = await evaluate(`Math.round(document.getElementById('server-rail').getBoundingClientRect().width)`);
      await evaluate(`Promise.all([import('/stores/settingsStore.ts'), import('/views/discord/DiscordWebView.ts')])
        .then(([{ settingsStore }, { discordWeb }]) => {
          settingsStore.acceptDiscordWebNotice();
          window.discordCommands = [];
          window.api = { ...window.api, openDiscordWeb: () => new Promise(() => {}),
            discordWebCommand: async command => {
              window.discordCommands.push(command.action === 'mouse' && command.type === 'down' ? 'press' : command.action);
              if (command.action === 'mouse' && command.type === 'down') window.discordPress = { x: command.x, y: command.y };
              if (command.action === 'layout') window.discordLayout = command;
              if (command.action === 'reload') return new Promise(resolve => { window.discordReloaded = resolve; });
            },
            onDiscordWebClosed: () => () => {}, onDiscordWebCursor: () => () => {},
            onDiscordWebFrame: callback => { window.discordFrame = callback; return () => {}; },
            onDiscordWebFullscreen: callback => { window.discordFullscreen = callback; return () => {}; } };
          window.discordToggle = () => discordWeb.toggle();
          window.discordState = () => {
            const overlay = document.querySelector('.discord-web');
            return {
              shown: !!overlay && !overlay.hidden && !overlay.hasAttribute('data-ui-closing'),
              gone: !overlay || overlay.hidden,
              marked: document.body.classList.contains('discord-web-shown'),
              pressed: document.querySelector('#server-rail-discord')?.getAttribute('aria-pressed'),
              loading: !!overlay && getComputedStyle(overlay.querySelector('.discord-web__loading')).display !== 'none',
            };
          };
          window.discordToggle();
        })`);
      const discord = () => evaluate('window.discordState()');
      const state = await discord();
      await check(state.shown && state.marked && state.pressed === 'true' && state.loading,
        `the Discord button shows Discord, loading, over Monky's main area ${JSON.stringify(state)}`);
      // The page fills the main area right of Monky's rail, above the footer, and is asked for exactly that size.
      const placed = `(() => {
        const rail = document.getElementById('server-rail').getBoundingClientRect();
        const page = document.querySelector('.discord-web__canvas').getBoundingClientRect();
        const footer = document.querySelector('.discord-web__footer').getBoundingClientRect();
        return { railRight: Math.round(rail.right), railWidth: Math.round(rail.width), pageLeft: Math.round(page.left),
          pageTop: Math.round(page.top), pageWidth: Math.round(page.width), pageBottom: Math.round(page.bottom),
          footerLeft: Math.round(footer.left), footerBottom: Math.round(footer.bottom), size: { width: innerWidth, height: innerHeight },
          layout: window.discordLayout };
      })()`;
      await check(await waitFor(`(() => { const s = ${placed}; return s.railWidth === ${railWidth} && s.pageLeft === s.railRight
        && s.pageTop === 0 && s.pageWidth === s.size.width - s.railRight && s.pageBottom === s.size.height - 26
        && s.footerLeft === s.railRight && s.footerBottom === s.size.height && s.layout?.visible
        && s.layout.width === s.size.width - s.railRight && s.layout.height === s.size.height - 26; })()`),
        `Discord fills the main area beside Monky's rail, which keeps its width ${JSON.stringify(await evaluate(placed))}`);
      const monkyInUse = `(() => {
        const monky = document.querySelector('#server-rail .server-rail-item').getBoundingClientRect();
        return !!document.elementFromPoint(monky.left + monky.width / 2, monky.top + monky.height / 2)?.closest('#server-rail');
      })()`;
      await check(await evaluate(monkyInUse), 'Monky\'s servers stay in use beside Discord');
      await evaluate(`window.discordFrame({ width: 200, height: 600, x: 0, y: 0, patchWidth: 1, patchHeight: 1, pixels: new Uint8Array(4) })`);
      await check(await waitFor('!window.discordState().loading'), 'the first picture of the page replaces the loading text');
      // A click on the page reaches Discord at the same point of its page.
      const press = (point, button) => {
        browser.webContents.sendInputEvent({ type: 'mouseDown', button, clickCount: 1, x: point.x, y: point.y });
        browser.webContents.sendInputEvent({ type: 'mouseUp', button, clickCount: 1, x: point.x, y: point.y });
      };
      const pagePoint = await center('.discord-web__canvas');
      await evaluate('window.discordPress = null');
      press(pagePoint, 'left');
      const inPlace = `(() => { const left = Math.round(document.getElementById('server-rail').getBoundingClientRect().right);
        return { press: window.discordPress, expected: { x: ${pagePoint.x} - left, y: ${pagePoint.y} } }; })()`;
      await check(await waitFor(`(() => { const s = ${inPlace}; return !!s.press && s.press.x === s.expected.x && s.press.y === s.expected.y; })()`),
        `a click on Discord reaches the page where it is drawn ${JSON.stringify(await evaluate(inPlace))}`);
      await evaluate('window.discordToggle()');
      await check(await waitFor('window.discordState().gone && !window.discordState().marked && window.discordState().pressed === "false"'),
        `the Discord button puts Discord away and shows Monky again ${JSON.stringify(await discord())}`);
      await evaluate('window.discordToggle()');
      await check(await waitFor('window.discordState().shown'), 'the Discord button shows Discord again');
      // The Monky server already on screen announces no navigation when clicked, yet it takes Monky's screen back from Discord.
      await evaluate(`Promise.all([import('/views/ServerRailView.ts'), import('/core/SessionManager.ts')])
        .then(([{ serverRailView }, { sessionManager }]) => {
          window.stubbedConnect = serverRailView.connectToSavedServer;
          delete serverRailView.connectToSavedServer;
          sessionManager.getActive().client.getStatus = () => 'CONNECTED';
          window.restoreConnect = () => {
            serverRailView.connectToSavedServer = window.stubbedConnect;
            delete sessionManager.getActive().client.getStatus;
          };
        })`);
      const current = await center('.server-rail-item.active[data-port="5101"] .server-rail-avatar');
      browser.webContents.sendInputEvent({ type: 'mouseMove', ...current });
      press(current, 'left');
      await check(await waitFor(`window.discordState().gone && !!document.querySelector('.server-rail-item.active[data-port="5101"]')`),
        `clicking the Monky server already on screen gives Monky's screen back ${JSON.stringify(await discord())}`);
      await evaluate('window.restoreConnect()');
      await evaluate('window.discordToggle()');
      await check(await waitFor('window.discordState().shown'), 'the Discord button shows Discord after a Monky server');
      // A video Discord shows on its whole screen: Monky's window shows the page alone on the whole screen,
      // and leaving it, by Esc in Monky or in the page, takes both out.
      const fullscreen = `(() => {
        const overlay = document.querySelector('.discord-web');
        const page = document.querySelector('.discord-web__canvas').getBoundingClientRect();
        const footer = document.querySelector('.discord-web__footer');
        return { marked: overlay.classList.contains('discord-web--fullscreen'), monky: document.fullscreenElement === overlay,
          page: page.left === 0 && page.top === 0 && page.width === innerWidth && page.height === innerHeight,
          footerGone: getComputedStyle(footer).display === 'none', layout: window.discordLayout,
          size: { width: innerWidth, height: innerHeight }, told: window.discordCommands.includes('exitFullscreen') };
      })()`;
      await evaluate('window.discordCommands = []; window.discordFullscreen(true)');
      await check(await waitFor(`(() => { const s = ${fullscreen}; return s.marked && s.monky && s.page && s.footerGone && !s.told
        && s.layout.width === s.size.width && s.layout.height === s.size.height; })()`),
        `a video on Discord's whole screen puts Monky's window on it with only the page ${JSON.stringify(await evaluate(fullscreen))}`);
      await evaluate('document.exitFullscreen()');
      await check(await waitFor(`(() => { const s = ${fullscreen}; return !s.marked && !s.monky && s.told; })()`),
        `Esc in Monky takes the page out of the whole screen too ${JSON.stringify(await evaluate(fullscreen))}`);
      await evaluate('window.discordCommands = []; window.discordFullscreen(true)');
      await check(await waitFor(`${fullscreen}.monky`), 'Discord takes the whole screen again');
      await evaluate('window.discordFullscreen(false)');
      await check(await waitFor(`(() => { const s = ${fullscreen}; return !s.marked && !s.monky && !s.told; })()`),
        `the page leaving the whole screen takes Monky out, without telling the page back ${JSON.stringify(await evaluate(fullscreen))}`);
      await check(await waitFor(`(() => { const s = ${placed}; return s.pageLeft === s.railRight && s.layout.width === s.size.width - s.railRight; })()`),
        `after the whole screen, Discord is back beside Monky's rail ${JSON.stringify(await evaluate(placed))}`);
      // The footer's reload button asks for the page again, and stays busy until it has loaded.
      const reload = `(() => { const b = document.querySelector('.discord-web__footer [data-action="reload"]');
        return b && { busy: b.getAttribute('aria-busy') === 'true', disabled: b.disabled,
          named: !!b.getAttribute('aria-label'), asked: window.discordCommands.filter(c => c === 'reload').length }; })()`;
      await evaluate(`window.discordCommands = []; document.querySelector('.discord-web__footer [data-action="reload"]').click();
        document.querySelector('.discord-web__footer [data-action="reload"]').click()`);
      await check(await waitFor(`(() => { const s = ${reload}; return s && s.busy && s.disabled && s.named && s.asked === 1; })()`),
        `the reload button asks Discord once and spins while the page loads ${JSON.stringify(await evaluate(reload))}`);
      await evaluate('window.discordReloaded()');
      await check(await waitFor(`(() => { const s = ${reload}; return !s.busy && !s.disabled; })()`),
        `the reload button is ready again once the page has loaded ${JSON.stringify(await evaluate(reload))}`);
      await evaluate('window.discordToggle()');
      await check(await waitFor('window.discordState().gone'), 'the Discord button puts Discord away after a reload');
      // Not allowed in the background (the default), putting Discord away ends its page, so it uses nothing.
      const background = (allowed) => evaluate(`import('/stores/settingsStore.ts').then(({ settingsStore }) => {
        settingsStore.discordWebBackground = ${allowed};
        settingsStore.save();
      })`);
      const openThenHide = async () => {
        await evaluate('window.discordCommands = []; window.discordToggle()');
        await check(await waitFor('window.discordState().shown'), 'the Discord button shows Discord again');
        await evaluate('window.discordToggle()');
        await check(await waitFor('window.discordState().gone'), 'the Discord button puts Discord away again');
      };
      await openThenHide();
      await check(await evaluate('window.discordCommands.includes("close")'),
        `by default, putting Discord away ends its page ${JSON.stringify(await evaluate('window.discordCommands'))}`);
      await background(true);
      await openThenHide();
      await check(!(await evaluate('window.discordCommands.includes("close")')),
        `allowed in the background, Discord put away keeps running ${JSON.stringify(await evaluate('window.discordCommands'))}`);
      await background(false);
      await check(await evaluate('window.discordCommands.includes("close")'), 'no longer allowed in the background, the page put away ends at once');
      // The compact layout hides Monky's rail behind its panels: Discord then starts at the window's edge,
      // and Monky's user card gives way with its slot, so Discord's own user panel takes the clicks.
      await emulateViewport(browser.webContents, 700, 900);
      await evaluate(`document.body.insertAdjacentHTML('beforeend', '<div id="compact-shell" data-compact-panel="navigation">'
        + '<div class="compact-footer" style="position: fixed; left: 0; right: 0; bottom: 0; height: 78px">'
        + '<div class="user-control-bar"></div></div></div>')`);
      await evaluate(`document.querySelector('#server-rail').style.visibility = 'hidden'`);
      await evaluate('window.discordToggle()');
      await check(await waitFor(`(() => { const s = ${placed}; return s.pageLeft === 0 && s.layout.width === s.size.width; })()`),
        `with Monky's rail hidden, Discord starts at the window's edge ${JSON.stringify(await evaluate(placed))}`);
      const panelReached = `[40, innerWidth - 40].map(x => document.elementFromPoint(x, innerHeight - ${26 + 20})?.className)`;
      await check(await waitFor(`${panelReached}.every(name => String(name).startsWith('discord-web'))`),
        `in the compact layout, Discord's user panel takes the clicks, not the slot of Monky's user card ${JSON.stringify(await evaluate(panelReached))}`);
      await evaluate(`document.querySelector('#server-rail').style.visibility = ''`);
      await check(await waitFor(`(() => { const s = ${placed}; return s.pageLeft === s.railRight && s.railRight > 0; })()`),
        `Monky's rail back in sight, Discord moves beside it again ${JSON.stringify(await evaluate(placed))}`);
      await evaluate('window.discordToggle()');
      await check(await waitFor('window.discordState().gone'), 'the Discord button puts Discord away in the compact layout');
      await evaluate(`document.getElementById('compact-shell').remove()`);

      // The picture and the banner of a server open large from its menu; without one, the option stays and explains why.
      await evaluate(`window.repaintRail('#e44')`);
      const pictures = await evaluate('window.pictureEntries(5101)');
      await check(pictures.image && !pictures.image.disabled && !pictures.image.hint && pictures.panorama?.disabled && pictures.panorama.hint,
        `the server's menu offers its picture and explains the missing banner ${JSON.stringify(pictures)}`);
      await evaluate('window.pictureMenu(5101).image.click()');
      await check(await waitFor(`document.querySelector('.attachment-lightbox img')?.src === window.liveIcon()`), 'the picture of the server opens large');
      await evaluate(`document.querySelector('.attachment-lightbox .lightbox-close').click()`);
      await check(await waitFor(`!document.querySelector('.attachment-lightbox')`), 'the large picture closes');
      const without = await evaluate('window.pictureEntries(5102)');
      await check(without.image?.disabled && without.image.hint && without.panorama?.disabled && without.panorama.hint !== pictures.panorama.hint,
        `a server not entered yet says what is missing ${JSON.stringify(without)}`);

      const compactOrder = JSON.stringify(await order());
      for (const [width, height, mobile] of [[390, 844, false], [412, 915, true], [1032, 1376, true]]) {
        await emulateViewport(browser.webContents, width, height, { mobile });
        const from = await center('.server-rail-item[data-port="5102"]');
        const to = await center('.server-rail-item[data-port="5103"]');
        await drag(from, { x: to.x, y: to.bottom - 4 }, null, async () => {
          await check(await evaluate(`!document.querySelector('.server-rail--dragging')`),
            `compact ${width}x${height} does not start reordering with a mouse`);
        });
        await check(JSON.stringify(await order()) === compactOrder, `compact ${width}x${height} preserves the saved order`);
        await check(await evaluate('window.reorderHold.pending() === 0'), 'scrolling does not leave a hold timer behind');
      }

      for (const [width, height] of [[412, 915], [1032, 1376]]) {
        await emulateViewport(browser.webContents, width, height);
        const before = await order();
        let calls = await evaluate('window.connectCalls');
        const from = await center(`.server-rail-item[data-port="${before[0]}"] .server-rail-avatar`);
        await touch('touchStart', from);
        await touch('touchEnd');
        await check(await waitFor(`window.connectCalls === ${calls + 1}`), 'a quick tap still opens the server');
        calls++;
        await check(await evaluate('window.reorderHold.pending() === 0'), 'a quick tap clears its hold timer');
        await check(JSON.stringify(await order()) === JSON.stringify(before), 'a quick tap preserves the server order');
        await touch('touchStart', from);
        await check(await waitFor('window.reorderHold.pending() === 1'), 'a real finger arms the hold');
        await check(await evaluate(`!document.querySelector('.server-rail--dragging')`), 'touching alone does not activate reordering');
        await evaluate('window.reorderHold.activate()');
        await check(await evaluate(`!!document.querySelector('.server-rail--dragging .dragging')`), 'holding highlights the dragged server');
        await check(await evaluate(`(() => {
          const item = document.querySelector('.server-rail-avatar');
          return !item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
            && !document.querySelector('.floating-context-menu:not([data-ui-closing])');
        })()`), 'a hold does not open the server context menu');
        const to = await center(`.server-rail-item[data-port="${before.at(-1)}"]`);
        for (let step = 1; step <= 5; step++) {
          await touch('touchMove', { x: from.x, y: Math.round(from.y + (to.bottom - 4 - from.y) * step / 5) });
          await frames();
          await check(await evaluate(`!!document.querySelector('.server-rail--dragging')`), 'native panning cannot cancel a held reorder');
        }
        await touch('touchEnd');
        await check(await waitFor(`!document.querySelector('.server-rail--dragging')`), 'releasing ends the touch drag');
        await check(JSON.stringify(await order()) === JSON.stringify([...before.slice(1), before[0]]),
          `a real held touch reorders servers at ${width}x${height}`);
        await check(await evaluate('window.connectCalls') === calls, 'dropping a held server never opens it');
        const cancelFrom = await center(`.server-rail-item[data-port="${before[1]}"]`);
        const afterDrop = JSON.stringify(await order());
        await touch('touchStart', cancelFrom);
        await check(await waitFor('window.reorderHold.pending() === 1'), 'a subsequent hold is armed');
        await evaluate('window.reorderHold.activate()');
        await touch('touchCancel');
        await check(await waitFor(`!document.querySelector('.server-rail--dragging')`), 'touch cancellation clears the highlight');
        await check(JSON.stringify(await order()) === afterDrop, 'a cancelled touch commits no reordering');
        await check(await evaluate('window.connectCalls') === calls, 'a cancelled touch opens no server');
        await touch('touchStart', cancelFrom);
        await check(await waitFor('window.reorderHold.pending() === 1'), 'a stationary hold is armed');
        await evaluate('window.reorderHold.activate()');
        await touch('touchEnd');
        await frames();
        await check(JSON.stringify(await order()) === afterDrop, 'holding and releasing in place preserves the order');
        await check(await evaluate('window.connectCalls') === calls, 'holding and releasing in place does not open the server');
      }

      await emulateViewport(browser.webContents, 412, 915);
      await evaluate('window.addScrollServers()');
      const beforeScroll = JSON.stringify(await order());
      const callsBeforeScroll = await evaluate('window.connectCalls');
      const start = await evaluate(`(() => {
        const list = document.querySelector('.server-rail-list');
        const box = list.getBoundingClientRect();
        if (list.scrollHeight <= list.clientHeight) throw new Error('The touch regression needs an overflowing server list');
        return { x: box.left + box.width / 2, y: Math.min(box.bottom - 24, box.top + 280), scrollTop: list.scrollTop };
      })()`);
      await browser.webContents.debugger.sendCommand('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ x: start.x, y: start.y }],
      });
      for (let step = 1; step <= 10; step++) {
        await browser.webContents.debugger.sendCommand('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: start.x, y: start.y - step * 16 }],
        });
        await frames();
        await check(await evaluate(`!document.querySelector('.server-rail--dragging')`), 'a real finger scroll never starts reordering');
      }
      await browser.webContents.debugger.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await check(await waitFor(`document.querySelector('.server-rail-list').scrollTop > ${start.scrollTop} + 40`),
        'a real finger gesture scrolls the overflowing server list');
      await check(JSON.stringify(await order()) === beforeScroll, 'touch scrolling preserves every saved server position');
      await check(await evaluate('window.connectCalls') === callsBeforeScroll, 'touch scrolling does not open a server');
      await check(await evaluate('window.reorderHold.pending() === 0'), 'native scrolling cancels the pending hold');
      const visible = await evaluate(`(() => {
        const list = document.querySelector('.server-rail-list');
        const bounds = list.getBoundingClientRect();
        return [...list.querySelectorAll('.server-rail-item')].filter(item => {
          const box = item.getBoundingClientRect();
          return box.top >= bounds.top + 8 && box.bottom <= bounds.bottom - 8;
        }).slice(0, 3).map(item => Number(item.dataset.port));
      })()`);
      await check(visible.length === 3, 'the overflowing list has three visible drag targets');
      const fullOrder = await order();
      const heldFrom = await center(`.server-rail-item[data-port="${visible[0]}"]`);
      await touch('touchStart', heldFrom);
      await check(await waitFor('window.reorderHold.pending() === 1'), 'holding inside a scrolled list is armed');
      await evaluate('window.reorderHold.activate()');
      const scrollWhileHeld = await evaluate(`document.querySelector('.server-rail-list').scrollTop`);
      const heldTo = await center(`.server-rail-item[data-port="${visible[2]}"]`);
      await touch('touchMove', { x: heldTo.x, y: heldTo.bottom - 4 });
      await frames();
      await check(await evaluate(`!!document.querySelector('.server-rail--dragging')
        && document.querySelector('.server-rail-list').scrollTop === ${scrollWhileHeld}`),
      'holding switches an overflowing list from native scrolling to reordering');
      await touch('touchEnd');
      const reordered = fullOrder.filter(port => port !== visible[0]);
      reordered.splice(reordered.indexOf(visible[2]) + 1, 0, visible[0]);
      await check(JSON.stringify(await order()) === JSON.stringify(reordered), 'a held touch commits the intended position in an overflowing list');
      await check(await evaluate('window.connectCalls') === callsBeforeScroll, 'a held drag in a scrolled list never opens a server');
      console.log('Server rail reorder DOM passed');
      await finish(0);
    } catch (error) {
      console.error(error);
      await finish(1);
    }
  });
}

async function setupRail() {
  localStorage.clear();
  const saved = (host, port, lastConnected) => ({ host, port, name: host, lastConnected });
  localStorage.setItem('monky_saved_servers', JSON.stringify([
    saved('a.test', 5101, 3), saved('b.test', 5102, 2), saved('c.test', 5103, 1),
  ]));
  // Servers answer the status probe only once a step makes them reachable.
  const reachable = new Set();
  window.fetch = async (url) => {
    if (!reachable.has(new URL(String(url)).hostname)) throw new Error('offline fixture');
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const [{ connectionStore }, { sessionManager }, { serverRailView }] = await Promise.all([
    import('/stores/connectionStore.ts'), import('/core/SessionManager.ts'), import('/views/ServerRailView.ts'),
  ]);
  connectionStore.loadSavedServers();
  connectionStore.loadRailLayout();
  const session = sessionManager.create('a.test', 5101, 'Fixture');
  const icon = color => `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><rect width="44" height="44" fill="${color}"/></svg>`)}`;
  session.serverStore.serverDetails = {
    id: 'server-a', name: 'A', iconUrl: icon('#e44'),
    channels: [], categories: [], members: [], knownMembers: [], voiceStates: {}, roles: [], userRoles: [],
  };
  // A background event that changes what the rail shows, so it is drawn again.
  window.repaintRail = (color) => window.setLiveIcon(icon(color));
  window.setLiveIcon = (iconUrl) => {
    session.serverStore.serverDetails = { ...session.serverStore.serverDetails, iconUrl };
    serverRailView.render();
  };
  sessionManager.activate(session.key);
  window.liveIcon = () => session.serverStore.serverDetails.iconUrl;
  window.pictureMenu = (port) => {
    document.querySelector(`.server-rail-item[data-port="${port}"] .server-rail-avatar`)
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const menu = document.querySelector('.floating-context-menu:not([data-ui-closing])');
    return Object.fromEntries(['image', 'panorama'].map(icon => [icon, [...menu.querySelectorAll('button')]
      .find(button => button.querySelector('.material-symbols-outlined').textContent === icon)]));
  };
  window.pictureEntries = (port) => {
    const found = Object.fromEntries(Object.entries(window.pictureMenu(port)).map(([icon, button]) => [icon, button && {
      disabled: button.disabled, hint: button.querySelector('.context-menu-hint')?.textContent ?? '',
    }]));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return found;
  };
  window.connectCalls = 0;
  // Counts slide animations on folder contents, to tell a smooth opening from a jump.
  const animate = Element.prototype.animate;
  window.animatedFolders = 0;
  Element.prototype.animate = function (...args) {
    if (this.classList?.contains('server-rail-folder-children')) window.animatedFolders++;
    return animate.apply(this, args);
  };
  serverRailView.connectToSavedServer = async () => { window.connectCalls++; };
  window.probeOnline = async (host) => {
    reachable.add(host);
    await serverRailView.refreshServerRailStatuses();
  };
  window.railOrder = () => connectionStore.railLayout.flatMap(node => node.type === 'server'
    ? [node.port] : node.children.map(child => `folder:${child.port}`));
  window.addScrollServers = () => {
    for (let index = 0; index < 12; index++) connectionStore.addSavedServer(saved(`scroll-${index}.test`, 5200 + index, 0));
  };
  window.railState = () => {
    const rail = document.querySelector('#server-rail');
    return {
      order: window.railOrder(),
      dragging: rail.classList.contains('server-rail--dragging'),
      marked: [...rail.querySelectorAll('.dragging')].map(node => node.dataset.port ?? node.dataset.folderId),
      html: rail.innerHTML.slice(0, 600),
    };
  };
  const { folderSettingsModal } = await import('/views/FolderSettingsModal.ts');
  const folder = () => connectionStore.railLayout.find(node => node.type === 'folder');
  window.folderState = () => folder() && { name: folder().name, color: folder().color };
  window.openFolderSettings = () => folderSettingsModal.open(folder().id);
  window.collapseAll = () => connectionStore.collapseAllFolders();
  const { appEvents } = await import('/core/EventBus.ts');
  appEvents.on('connection.saved_servers_changed', () => serverRailView.render());
  serverRailView.render();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  if (!document.querySelector('.server-rail-item.active[data-port="5101"] img')) throw new Error('The connected server did not render with its icon');
}
