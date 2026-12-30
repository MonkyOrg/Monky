// Locking the phone froze the camera for the whole call: the call's Android service held only the microphone, and
// Android cuts the camera of an app off screen whose service doesn't hold it.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { isCameraSeen } = require('../src/app/call/cameraVisibility.ts');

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
