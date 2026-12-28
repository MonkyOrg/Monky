'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadMain } = require('./mainModules.cjs');

/** A debugger's on, gathering into handlers one function per event that calls every listener in turn. */
function listenInto(handlers) {
  return (name, handler) => {
    const earlier = handlers[name];
    handlers[name] = earlier ? (...args) => { earlier(...args); handler(...args); } : handler;
  };
}

/**
 * Opens a Discord page on fake Electron pieces: `debuggerApi` stands for DevTools, `inputs` gathers what the page itself
 * receives, `seen` what the page set up (its window's options, its handlers and its session's permission handler).
 */
function openPage(debuggerApi, { zoom = 1, inputs = [], events = {}, seen = {}, url = 'https://discord.com/channels/@me', run = async () => undefined, dialog = {} } = {}) {
  const noop = () => undefined;
  seen.on = {};
  seen.once = {};
  const contents = {
    debugger: debuggerApi,
    executeJavaScriptInIsolatedWorld: run,
    isDestroyed: () => false, on: (name, handler) => { seen.on[name] = handler; }, once: (name, handler) => { seen.once[name] = handler; },
    removeListener: (name, handler) => { if (seen.once[name] === handler) delete seen.once[name]; },
    reloadIgnoringCache: () => { seen.reloads = (seen.reloads ?? 0) + 1; }, setFrameRate: noop,
    setWindowOpenHandler: noop, loadURL: async () => undefined, getURL: () => url,
    getZoomFactor: () => zoom, setZoomFactor: noop, isPainting: () => false, startPainting: noop, stopPainting: noop, invalidate: noop,
    sendInputEvent: event => inputs.push(event),
  };
  class BrowserWindow {
    constructor(options) { seen.options = options; this.webContents = contents; }
    isDestroyed() { return false; }
    once() {}
    destroy() {}
    getContentSize() { return [100, 100]; }
    setContentSize() {}
  }
  const discordSession = new Proxy({ setPermissionRequestHandler: handler => { seen.permission = handler; } }, {
    get: (target, name) => target[name] ?? noop,
  });
  const session = { fromPartition: () => discordSession };
  const app = { getName: () => 'Monky', userAgentFallback: 'Mozilla/5.0 Chrome/1 Electron/1 Monky/1' };
  const { DiscordWebPage } = loadMain('discordWebPage', {
    packages: { electron: { app, BrowserWindow, session, dialog, screen: { getDisplayMatching: () => ({ scaleFactor: 1 }) }, shell: {} } },
  });
  const owner = { isDestroyed: () => false, getBounds: () => ({}), webContents: { getZoomFactor: () => zoom } };
  seen.owner = owner;
  const page = new DiscordWebPage(owner, events);
  page.open();
  return page;
}

test('the page shows its text cursor only while Monky\'s keyboard is on it and it is on screen', () => {
  const sent = [];
  const handlers = {};
  let attached = false;
  const page = openPage({
    isAttached: () => attached,
    attach: () => { attached = true; },
    on: listenInto(handlers),
    sendCommand: async (method, params) => { sent.push(`${method}:${params.enabled}`); },
  });
  page.layout(100, 100, true);
  assert.deepEqual(sent, [], 'a page Monky shows but does not type into stays unfocused, so Discord keeps notifying');
  page.focus(true);
  page.focus(true);
  assert.deepEqual(sent, ['Emulation.setFocusEmulationEnabled:true']);
  page.layout(100, 100, false);
  page.layout(100, 100, true);
  page.focus(false);
  assert.deepEqual(sent.slice(1), ['Emulation.setFocusEmulationEnabled:false', 'Emulation.setFocusEmulationEnabled:true',
    'Emulation.setFocusEmulationEnabled:false']);
  // Someone else detached the debugger (DevTools): the next focus attaches it again.
  page.focus(true);
  attached = false;
  handlers.detach();
  page.focus(false);
  page.focus(true);
  assert.equal(attached, true);
  assert.deepEqual(sent.slice(4), ['Emulation.setFocusEmulationEnabled:true', 'Emulation.setFocusEmulationEnabled:true']);
});

test('each picture reaches Monky\'s window on the next turn, never behind a timer, and carries only the page\'s pixels', async t => {
  // A short timer on Windows rounds up to its ~15 ms tick and held Discord near 38 frames a second.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames = [];
  const seen = {};
  let read = 0;
  const page = openPage({ isAttached: () => false, attach: () => undefined, on: () => undefined, sendCommand: async () => ({}) },
    { events: { frame: frame => frames.push(frame) }, seen, run: async () => { read += 1; } });
  const image = { getSize: () => ({ width: 100, height: 50 }),
    crop: rect => ({ toBitmap: () => new Uint8Array(rect.width * rect.height * 4) }) };
  const nextTurn = () => new Promise(resolve => setImmediate(resolve));
  page.layout(100, 50, true);
  seen.on.paint({}, { x: 10, y: 5, width: 20, height: 10 }, image);
  seen.on.paint({}, { x: 0, y: 0, width: 4, height: 4 }, image);
  await nextTurn();
  assert.deepEqual(frames.map(({ pixels, ...rest }) => ({ ...rest, bytes: pixels.length })),
    [{ width: 100, height: 50, x: 0, y: 0, patchWidth: 30, patchHeight: 15, bytes: 30 * 15 * 4 }],
    'the paints of one turn go at once, as one patch');
  assert.equal(read, 0, 'nothing is read from the page to send a picture');
  page.layout(100, 50, false);
  seen.on.paint({}, { x: 0, y: 0, width: 4, height: 4 }, image);
  await nextTurn();
  assert.equal(frames.length, 1, 'a page Monky does not show sends no picture');
});

test('a click on a frame from another site, like Discord\'s captcha, reaches that frame at its own point', async () => {
  const handlers = {};
  const dispatched = [];
  const commands = [];
  const inputs = [];
  let autoAttach = null;
  // The captcha's frame sits at (100, 200) on the page, 300 by 80 CSS pixels.
  const inFrame = ({ x, y }) => x >= 100 && x < 400 && y >= 200 && y < 280;
  const page = openPage({
    isAttached: () => false,
    attach: () => undefined,
    on: listenInto(handlers),
    sendCommand: async (method, params, session) => {
      commands.push(method);
      if (method === 'Target.setAutoAttach') {
        autoAttach = params;
        handlers.message({}, 'Target.attachedToTarget', { sessionId: 'captcha', targetInfo: { targetId: 'F1', type: 'iframe' } });
        handlers.message({}, 'Target.attachedToTarget', { sessionId: 'worker', targetInfo: { targetId: 'W1', type: 'worker' } });
      }
      // Discord's effects canvas covers the page with pointer-events: none; only a hit test that counts it finds it.
      if (method === 'DOM.getNodeForLocation') {
        return { backendNodeId: params.ignorePointerEventsNone !== false ? 5 : inFrame(params) ? 7 : 3 };
      }
      if (method === 'DOM.getFrameOwner') return { backendNodeId: params.frameId === 'F1' ? 7 : 9 };
      if (method === 'DOM.getBoxModel') return { model: { content: [100, 200, 400, 200, 400, 280, 100, 280] } };
      if (method === 'Input.dispatchMouseEvent') dispatched.push({ session, ...params });
      return {};
    },
  }, { zoom: 1.25, inputs });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const mouse = (type, x, y, extra = {}) => page.input({ action: 'mouse', type, x, y, modifiers: [], ...extra });
  page.layout(800, 600, true);
  mouse('move', 10, 10);
  await settle();
  // DevTools follows frames only: a worker it attached crashed Electron when Discord restarted it.
  assert.deepEqual(autoAttach.filter, [{ type: 'iframe' }]);
  assert.ok(!commands.includes('Target.detachFromTarget'), 'nothing that is not a frame is ever held');

  // A move overtaken by the next before it went anywhere is left out.
  mouse('move', 110, 210);
  mouse('move', 130, 230);
  mouse('down', 130, 230, { button: 'left', clickCount: 1, modifiers: ['leftbuttondown'] });
  // Dragged out of the frame, the pointer stays with it until released.
  mouse('move', 500, 500, { modifiers: ['leftbuttondown'] });
  mouse('up', 500, 500, { button: 'left', clickCount: 1 });
  mouse('move', 600, 550);
  page.input({ action: 'wheel', x: 150, y: 250, deltaX: 0, deltaY: 40, modifiers: ['shift'] });
  await settle();
  assert.deepEqual(dispatched.map(({ session, type, x, y, button, buttons, clickCount, deltaY, modifiers }) =>
    [session, type, x, y, button, buttons, clickCount, deltaY, modifiers]), [
    ['captcha', 'mouseMoved', 30, 30, 'none', 0, 0, undefined, 0],
    ['captcha', 'mousePressed', 30, 30, 'left', 1, 1, undefined, 0],
    ['captcha', 'mouseMoved', 400, 300, 'none', 1, 0, undefined, 0],
    ['captcha', 'mouseReleased', 400, 300, 'left', 0, 1, undefined, 0],
    ['captcha', 'mouseWheel', 50, 50, undefined, undefined, undefined, 40, 8],
  ]);
  // Everywhere else the page receives the input itself, in its own pixels at Monky's zoom.
  assert.deepEqual(inputs.map(({ type, x, y }) => [type, x, y]), [['mouseMove', 13, 13], ['mouseMove', 750, 688]]);
});

test('files dropped on the page reach Discord as a drag from the system, over the drop zone it drew, and only real files go', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-discord-drop-'));
  const file = path.join(folder, 'photo.png');
  fs.writeFileSync(file, 'png');
  const sent = [];
  try {
    const page = openPage({
      isAttached: () => false,
      attach: () => undefined,
      on: () => undefined,
      sendCommand: async (method, params) => { sent.push({ method, ...params }); },
    }, { zoom: 1.25, run: async () => { sent.push('frames'); } });
    await page.drop(10, 20, [file]);
    assert.deepEqual(sent, [], 'a page Monky does not show takes no drop');
    page.layout(100, 100, true);
    await page.drop(10, 20, [file, folder, path.join(folder, 'missing.txt'), 'photo.png']);
    const drag = type => ({
      method: 'Input.dispatchDragEvent', type, x: 10, y: 20, data: { items: [], files: [file], dragOperationsMask: 1 },
    });
    // Discord draws its drop zone after the drag entered and accepts nothing before: the drag passes over it once drawn.
    assert.deepEqual(sent, [drag('dragEnter'), drag('dragOver'), 'frames', drag('dragOver'), drag('drop')],
      'only the existing file, by its full path, is dropped, in the page\'s CSS pixels whatever the zoom');
    sent.length = 0;
    await page.drop(10, 20, [folder]);
    assert.deepEqual(sent, [], 'a drop with no real file sends nothing');
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('a drag Discord starts, like reordering its servers, is carried over the page and dropped where the pointer lets go', async () => {
  const handlers = {};
  const sent = [];
  const inputs = [];
  const page = openPage({
    isAttached: () => false,
    attach: () => undefined,
    on: listenInto(handlers),
    sendCommand: async (method, params) => {
      if (method === 'Input.setInterceptDrags' || method === 'Input.dispatchDragEvent') sent.push({ method, ...params });
      return {};
    },
  }, { zoom: 1.25, inputs });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const mouse = (type, x, y, extra = {}) => page.input({ action: 'mouse', type, x, y, modifiers: [], ...extra });
  const data = { items: [{ mimeType: 'application/x-guild', data: '' }], dragOperationsMask: 16 };
  page.layout(800, 600, true);
  mouse('move', 36, 100);
  await settle();
  // Electron ends at once any drag an offscreen page starts: DevTools must take it first, from before the press.
  assert.deepEqual(sent, [{ method: 'Input.setInterceptDrags', enabled: true }]);
  sent.length = 0;

  mouse('down', 36, 100, { button: 'left', clickCount: 1, modifiers: ['leftbuttondown'] });
  mouse('move', 36, 110, { modifiers: ['leftbuttondown'] });
  handlers.message({}, 'Input.dragIntercepted', { data });
  mouse('move', 36, 150, { modifiers: ['leftbuttondown', 'shift'] });
  mouse('move', 36, 170, { modifiers: ['leftbuttondown'] });
  mouse('move', 36, 200, { modifiers: ['leftbuttondown'] });
  mouse('up', 36, 200, { button: 'left', clickCount: 1 });
  assert.equal(inputs.at(-1).type, 'mouseMove', 'the release waits for the drop');
  await settle();
  await settle();
  const drag = (type, y, modifiers = 0) => ({ method: 'Input.dispatchDragEvent', type, x: 36, y, modifiers, data });
  assert.deepEqual(sent, [drag('dragEnter', 150, 8), drag('dragOver', 150, 8), drag('dragOver', 200), drag('drop', 200)],
    'moves overtaken before they went are left out, the entering one never, in the page\'s CSS pixels whatever the zoom');
  assert.deepEqual(inputs.map(({ type, x, y }) => [type, x, y]),
    [['mouseMove', 45, 125], ['mouseDown', 45, 125], ['mouseMove', 45, 138], ['mouseUp', 45, 250]],
    'while the drag goes on the page receives no move, and the release ends the press after the drop');

  sent.length = 0;
  mouse('down', 36, 100, { button: 'left', clickCount: 1, modifiers: ['leftbuttondown'] });
  handlers.message({}, 'Input.dragIntercepted', { data });
  mouse('move', 36, 120, { modifiers: ['leftbuttondown'] });
  page.input({ action: 'key', type: 'down', keyCode: 'Escape', modifiers: [] });
  mouse('move', 36, 130, { modifiers: ['leftbuttondown'] });
  await settle();
  assert.deepEqual(sent.map(({ type }) => type), ['dragEnter', 'dragOver', 'dragCancel'], 'Escape ends the drag without dropping it');
  assert.ok(!inputs.some(event => event.type === 'keyDown'), 'the Escape that ended the drag does not reach Discord');

  sent.length = 0;
  mouse('up', 36, 130, { button: 'left', clickCount: 1 });
  handlers.message({}, 'Input.dragIntercepted', { data });
  mouse('move', 36, 140);
  await settle();
  assert.deepEqual(sent.map(({ type }) => type), ['dragCancel'], 'a drag reported after the release is ended, not carried');
});

test('the files Discord asks for are chosen over Monky\'s window and handed to the field that asked', async () => {
  const handlers = {};
  const sent = [];
  const asked = [];
  let attached = false;
  let answer = { canceled: false, filePaths: ['C:\\fotos\\a.png', 'C:\\fotos\\b.png'] };
  const seen = {};
  const page = openPage({
    isAttached: () => attached,
    attach: () => { attached = true; },
    on: listenInto(handlers),
    sendCommand: async (method, params) => { sent.push([method, params]); return {}; },
  }, { seen, dialog: { showOpenDialog: async (parent, options) => { asked.push([parent, options]); return answer; } } });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  page.layout(800, 600, true);
  page.input({ action: 'mouse', type: 'move', x: 10, y: 10, modifiers: [] });
  page.input({ action: 'mouse', type: 'move', x: 12, y: 10, modifiers: [] });
  await settle();
  const chooserCommands = () => sent.filter(([method]) => method.startsWith('Page.') || method === 'DOM.setFileInputFiles');
  assert.deepEqual(chooserCommands(), [['Page.enable', undefined], ['Page.setInterceptFileChooserDialog', { enabled: true }]],
    'the page\'s chooser is taken once, before the person can reach Discord\'s buttons');

  handlers.message({}, 'Page.fileChooserOpened', { frameId: 'F', mode: 'selectMultiple', backendNodeId: 42 });
  await settle();
  assert.equal(asked.length, 1);
  assert.equal(asked[0][0], seen.owner, 'the chooser opens over Monky\'s window, not the hidden page\'s');
  assert.deepEqual(asked[0][1].properties, ['openFile', 'multiSelections']);
  assert.deepEqual(chooserCommands().slice(2), [['DOM.setFileInputFiles', { files: answer.filePaths, backendNodeId: 42 }]]);

  answer = { canceled: true, filePaths: [] };
  handlers.message({}, 'Page.fileChooserOpened', { frameId: 'F', mode: 'selectSingle', backendNodeId: 43 });
  await settle();
  assert.deepEqual(asked[1][1].properties, ['openFile']);
  assert.equal(chooserCommands().length, 3, 'a cancelled choice gives Discord nothing');

  // DevTools let go of the page (someone opened them): the chooser is taken again on the next input.
  attached = false;
  handlers.detach();
  page.input({ action: 'key', type: 'down', keyCode: 'Enter', modifiers: [] });
  await settle();
  assert.deepEqual(chooserCommands().slice(3).map(([method]) => method), ['Page.enable', 'Page.setInterceptFileChooserDialog']);
});

test('a video Discord shows on its whole screen, from its page or an embed, fills the page and Monky follows it in and out', () => {
  const inputs = [];
  const told = [];
  const seen = {};
  const page = openPage({ isAttached: () => false, attach: () => undefined, on: () => undefined, sendCommand: async () => ({}) },
    { inputs, seen, events: { fullscreen: fullscreen => told.push(fullscreen), closed: () => undefined } });
  // Allowed to take the screen, the hidden window would cover it and show.
  assert.equal(seen.options.fullscreenable, false);
  const contents = page.liveContents();
  const asks = (permission, requestingUrl, on = contents) => {
    let answer;
    seen.permission(on, permission, granted => { answer = granted; }, { requestingUrl });
    return answer;
  };
  assert.equal(asks('fullscreen', 'https://discord.com/channels/@me'), true);
  assert.equal(asks('fullscreen', 'https://www.youtube.com/embed/abc'), true, 'a video embedded in Discord may take the screen');
  assert.equal(asks('media', 'https://www.youtube.com/embed/abc'), false, 'an embed gets nothing else');
  assert.equal(asks('fullscreen', 'https://example.com/', { getURL: () => 'https://example.com/' }), false);

  page.exitFullscreen();
  assert.deepEqual(inputs, [], 'a page not on the whole screen is left alone');
  seen.on['enter-html-full-screen']();
  seen.on['enter-html-full-screen']();
  assert.deepEqual(told, [true]);
  page.exitFullscreen();
  assert.deepEqual(inputs.map(({ type, keyCode }) => `${type}:${keyCode}`), ['keyDown:Escape', 'keyUp:Escape']);
  seen.on['leave-html-full-screen']();
  assert.deepEqual(told, [true, false]);
  page.close();
  told.length = 0;
  seen.on['enter-html-full-screen']();
  assert.deepEqual(told, [], 'a closed page tells nothing');
});

test('reloading asks Discord for the page past the cache and settles once it has loaded, or once the page is gone', async () => {
  const seen = {};
  const page = openPage({ isAttached: () => false, attach: () => undefined, on: () => undefined, sendCommand: async () => ({}) },
    { seen, events: { closed: () => undefined } });
  let settled = false;
  const loading = page.reload().then(() => { settled = true; });
  assert.equal(seen.reloads, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'the page is still loading');
  seen.once['did-stop-loading']();
  await loading;
  assert.deepEqual(Object.keys(seen.once).filter(name => name === 'did-stop-loading' || name === 'destroyed'), [],
    'nothing is left listening once it settled');
  const gone = page.reload();
  seen.once.destroyed();
  await gone;
  assert.equal(seen.reloads, 2);
  page.close();
  await page.reload();
  assert.equal(seen.reloads, 2, 'a closed page has nothing to reload');
});