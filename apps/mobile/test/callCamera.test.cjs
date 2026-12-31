// Locking the phone froze the camera for the whole call: the call's Android service held only the microphone, and
// Android cuts the camera of an app off screen whose service doesn't hold it.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { CameraPause } = require('../src/app/call/cameraPause.ts');
const { isCameraSeen, leavesCamera } = require('../src/app/call/cameraVisibility.ts');

test('the Android call service may hold the camera', () => {
  const manifest = readFileSync(path.join(__dirname, '../modules/monky-call/android/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE_CAMERA"/);
  const types = /MonkyCallService"[^>]*foregroundServiceType="([^"]*)"/.exec(manifest)?.[1].split('|') ?? [];
  assert.ok(types.includes('camera'), `service types: ${types.join(', ')}`);
});

test('a locked iPhone tells the room its camera is off, and on again when Monky returns', () => {
  assert.deepEqual(['active', 'inactive', 'background', 'active'].map(state => isCameraSeen(true, 'ios', state)), [true, true, false, true]);
});

test('a locked Android keeps its camera on; a camera that is off stays off', () => {
  assert.equal(isCameraSeen(true, 'android', 'background'), true);
  assert.equal(isCameraSeen(false, 'android', 'active'), false);
});

function phone({ inBackground = false, open = async () => {} } = {}) {
  const state = { app: 'active', camera: true, log: [], failures: 0 };
  const pause = new CameraPause({
    filming: () => state.camera,
    offScreen: () => leavesCamera(inBackground, 'android', state.app),
    switchCamera: async on => {
      if (on) await open(state);
      state.camera = on;
      state.log.push(on);
    },
    failed: () => { state.failures++; },
  });
  return { state, pause, go: app => { state.app = app; return pause.sync(); } };
}

test('the camera follows Monky to the background unless the person says otherwise', () => {
  assert.equal(leavesCamera(true, 'android', 'background'), false);
  assert.equal(leavesCamera(false, 'android', 'background'), true);
  assert.equal(leavesCamera(false, 'android', 'active'), false);
});

test('with the option off, the camera stops off screen and comes back on return', async () => {
  const { state, go } = phone();
  await go('background');
  assert.equal(state.camera, false);
  await go('active');
  assert.equal(state.camera, true);
  assert.deepEqual(state.log, [false, true]);
});

test('a camera that was off, or was turned off meanwhile, does not turn on by itself', async () => {
  const off = phone();
  off.state.camera = false;
  await off.go('background');
  await off.go('active');
  assert.deepEqual(off.state.log, []);

  const ended = phone();
  await ended.go('background');
  ended.pause.forget();
  await ended.go('active');
  assert.deepEqual(ended.state.log, [false]);
});

test('leaving again while the camera reopens tries once more on the next return', async () => {
  let leave = true;
  const { state, go } = phone({ open: async own => {
    if (!leave) return;
    leave = false;
    own.app = 'background';
    throw new Error('camera refused in the background');
  } });
  await go('background');
  await go('active');
  assert.equal(state.camera, false);
  assert.equal(state.failures, 0);
  await go('active');
  assert.equal(state.camera, true);
});

test('a camera that does not reopen is reported', async () => {
  const { state, go } = phone({ open: async () => { throw new Error('in use'); } });
  await go('background');
  await go('active');
  assert.equal(state.failures, 1);
});
