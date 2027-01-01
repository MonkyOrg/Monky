const assert = require('node:assert/strict');
const { test } = require('node:test');
const { CameraEffectError, DEFAULT_CAMERA_EFFECT_SETTINGS } = require('@monky/client-core');
const {
  backgroundName, patchCameraEffectChoices, restoreCameraEffectChoices, serializeCameraEffectChoices,
} = require('../src/app/call/cameraEffectChoices.ts');

const settingsError = error => error instanceof CameraEffectError && error.code === 'settings';
const picture = { file: 'background-1.jpg', name: 'Praia.heic', width: 1280, height: 960 };

test('nothing saved starts with the effects off, and saved choices come back whole', () => {
  const first = restoreCameraEffectChoices(null);
  assert.deepEqual(first, { settings: { ...DEFAULT_CAMERA_EFFECT_SETTINGS }, background: null });
  const chosen = { settings: { ...first.settings, mode: 'image', backgroundZoom: 180 }, background: picture };
  assert.deepEqual(restoreCameraEffectChoices(serializeCameraEffectChoices(chosen)), chosen);
});

test('unreadable choices are an error, never "off"', () => {
  const saved = change => JSON.stringify({ version: 1, settings: { ...DEFAULT_CAMERA_EFFECT_SETTINGS }, background: picture, ...change });
  for (const text of [
    '', '{', 'null', '[]', saved({ version: 2 }), saved({ settings: { mode: 'blur' } }), saved({ background: undefined }),
    saved({ background: { ...picture, file: '../../monky.db' } }), saved({ background: { ...picture, width: 0 } }),
    saved({ background: { ...picture, name: 'x'.repeat(161) } }),
  ]) {
    assert.throws(() => restoreCameraEffectChoices(text), settingsError, text);
  }
});

test('a change keeps the picture and is refused when invalid', () => {
  const choices = { settings: { ...DEFAULT_CAMERA_EFFECT_SETTINGS }, background: picture };
  const blurred = patchCameraEffectChoices(choices, { mode: 'blur', blurRadius: 8 });
  assert.deepEqual([blurred.settings.mode, blurred.settings.blurRadius, blurred.background], ['blur', 8, picture]);
  assert.throws(() => patchCameraEffectChoices(choices, { blurRadius: 900 }), settingsError);
});

test('only choosing "off" starts unreadable choices over', () => {
  assert.throws(() => patchCameraEffectChoices(null, { mode: 'blur' }), settingsError);
  assert.throws(() => patchCameraEffectChoices(null, { mirror: true }), settingsError);
  assert.deepEqual(patchCameraEffectChoices(null, { mode: 'off' }), restoreCameraEffectChoices(null));
});

test('a picture without a name, or with a very long one, can still be saved', () => {
  assert.equal(backgroundName(null, 'Imagem'), 'Imagem');
  assert.equal(backgroundName('  ', 'Imagem'), 'Imagem');
  assert.equal(backgroundName('x'.repeat(500), 'Imagem').length, 160);
});
