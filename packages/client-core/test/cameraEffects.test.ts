import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CAMERA_EFFECT_MODES, CameraEffectError, DEFAULT_CAMERA_EFFECT_SETTINGS, backgroundImageRect, backgroundPositionForOffset,
  cameraEffectFrameRate, fitCameraEffectSize, isCameraEffectMode, moveBackground, needsBackgroundImage, needsCameraProcessing,
  needsPersonSegmentation, restoreCameraEffectSettings, settingsForNewBackground, settingsWithoutBackground, zoomBackgroundAt,
} from '../src';

const defaults = () => ({ ...DEFAULT_CAMERA_EFFECT_SETTINGS });
const isSettingsError = (error: unknown) => error instanceof CameraEffectError && error.code === 'settings';
const framing = (backgroundZoom: number, backgroundPositionX: number, backgroundPositionY: number) =>
  ({ backgroundZoom, backgroundPositionX, backgroundPositionY });

test('camera effects default to Off and preserve all four explicit effect choices', () => {
  assert.equal(defaults().mode, 'off');
  assert.equal(defaults().limitQuality, false);
  assert.deepEqual(CAMERA_EFFECT_MODES, ['off', 'blur', 'color', 'image', 'chroma']);
  for (const mode of CAMERA_EFFECT_MODES) {
    assert.equal(restoreCameraEffectSettings({ ...defaults(), mode }).mode, mode);
    assert.equal(isCameraEffectMode(mode), true);
  }
  assert.equal(isCameraEffectMode('green-screen'), false);
  assert.equal(needsPersonSegmentation('chroma'), false, 'physical chroma must not become an AI green backdrop');
  assert.equal(needsPersonSegmentation('off'), false);
  for (const mode of ['blur', 'color', 'image'] as const) assert.equal(needsPersonSegmentation(mode), true);
  assert.equal(needsBackgroundImage({ ...defaults(), mode: 'image' }), true);
  assert.equal(needsBackgroundImage({ ...defaults(), mode: 'chroma', backgroundSource: 'image' }), true);
  assert.equal(needsBackgroundImage({ ...defaults(), mode: 'chroma', backgroundSource: 'color' }), false);
});

test('corrupt saved privacy choices reject instead of silently becoming Off', () => {
  for (const value of [null, undefined, false, [], 'blur', {}, { ...defaults(), mode: 'unknown' }]) {
    assert.throws(() => restoreCameraEffectSettings(value), isSettingsError);
  }
  for (const patch of [
    { backgroundColor: 'url(https://invalid.example/image)' }, { backgroundColor: '#fff' },
    { keyColor: '<svg>' }, { backgroundSource: 'transparent' }, { maxFps: 1000 }, { maxFps: NaN },
    { blurRadius: Infinity }, { personThreshold: -1 }, { edgeSoftness: 101 },
    { keyTolerance: 0 }, { keySoftness: 0 }, { spillReduction: -2 },
    { limitFpsTo30: 'false' }, { limitFpsTo30: 0 }, { limitFpsTo30: null }, { limitFpsTo30: undefined },
    { limitQuality: 'false' }, { limitQuality: 0 }, { limitQuality: null }, { limitQuality: undefined },
  ]) {
    assert.throws(() => restoreCameraEffectSettings({ ...defaults(), ...patch }), isSettingsError);
  }
  assert.equal(restoreCameraEffectSettings({ ...defaults(), backgroundColor: '#00FF00' }).backgroundColor, '#00ff00');
});

test('valid legacy FPS settings migrate to profile FPS without changing privacy choices', () => {
  const { limitQuality: _limit, ...legacy } = defaults();
  for (const mode of CAMERA_EFFECT_MODES) {
    for (const maxFps of [5, 15, 15.5, 24]) {
      const restored = restoreCameraEffectSettings({
        ...legacy, mode, maxFps, backgroundSource: 'image', backgroundColor: '#112233', blurRadius: 28,
      });
      assert.deepEqual(restored, {
        ...defaults(), mode, backgroundSource: 'image', backgroundColor: '#112233', blurRadius: 28,
      });
      assert.equal('maxFps' in restored, false);
      assert.equal(cameraEffectFrameRate(60, restored.limitQuality), 60);
    }
  }
  assert.equal(restoreCameraEffectSettings({ ...defaults(), limitQuality: true }).limitQuality, true);
  assert.equal(restoreCameraEffectSettings({ ...legacy, maxFps: 15, limitFpsTo30: true }).limitQuality, true);
});

test('settings saved before mirror, person focus and framing existed load with their defaults', () => {
  const {
    mirror: _mirror, personFocus: _focus, backgroundZoom: _zoom, backgroundPositionX: _x, backgroundPositionY: _y, ...older
  } = defaults();
  assert.deepEqual(restoreCameraEffectSettings({ ...older, mode: 'image' }), { ...defaults(), mode: 'image' });
  const chosen = { ...defaults(), mirror: true, personFocus: 'main', backgroundZoom: 250, backgroundPositionX: 12.5, backgroundPositionY: 100 };
  assert.deepEqual(restoreCameraEffectSettings(chosen), chosen);
  for (const patch of [
    { mirror: 'true' }, { mirror: null }, { personFocus: 'nearest' }, { personFocus: null },
    { backgroundZoom: 99 }, { backgroundZoom: 401 }, { backgroundZoom: NaN },
    { backgroundPositionX: -1 }, { backgroundPositionY: 101 }, { backgroundPositionX: '50' },
  ]) {
    assert.throws(() => restoreCameraEffectSettings({ ...defaults(), ...patch }), isSettingsError);
  }
});

test('mirroring alone still routes the camera through the processor', () => {
  assert.equal(needsCameraProcessing(defaults()), false);
  assert.equal(needsCameraProcessing({ ...defaults(), mirror: true }), true);
  for (const mode of CAMERA_EFFECT_MODES.filter((value) => value !== 'off')) {
    assert.equal(needsCameraProcessing({ ...defaults(), mode }), true);
  }
});

test('the background image covers the frame at any zoom and position, and dragging inverts the placement', () => {
  // `+ 0` turns -0 into 0: both place the image at the same pixel.
  const place = (...args: Parameters<typeof backgroundImageRect>) => {
    const { x, y, width, height } = backgroundImageRect(...args);
    return { x: x + 0, y: y + 0, width, height };
  };
  assert.deepEqual(place(40, 40, 120, 40, framing(100, 50, 50)), { x: -40, y: 0, width: 120, height: 40 });
  assert.deepEqual(place(40, 40, 120, 40, framing(200, 0, 0)), { x: 0, y: 0, width: 240, height: 80 });
  assert.deepEqual(place(40, 40, 120, 40, framing(200, 100, 100)), { x: -200, y: -40, width: 240, height: 80 });
  for (const zoom of [100, 175, 400]) {
    for (const position of [0, 33, 100]) {
      const rect = backgroundImageRect(64, 36, 30, 50, framing(zoom, position, position));
      assert.ok(rect.x <= 0 && rect.y <= 0 && rect.x + rect.width >= 64 - 1e-9 && rect.y + rect.height >= 36 - 1e-9);
      assert.ok(Math.abs(backgroundPositionForOffset(36, rect.height, rect.y) - position) < 1e-9);
    }
  }
  assert.equal(backgroundPositionForOffset(40, 40, 0), 50, 'An axis without slack stays centered');
  assert.equal(backgroundPositionForOffset(40, 120, 30), 0, 'Dragging past an edge stops at that edge');
  assert.equal(backgroundPositionForOffset(40, 120, -500), 100);
  for (const size of [0, -1, NaN, Infinity]) {
    assert.throws(() => backgroundImageRect(size, 40, 120, 40, framing(100, 50, 50)), (error: unknown) =>
      error instanceof CameraEffectError && error.code === 'processing');
  }
});

test('zooming around a point keeps the image under it and never uncovers the frame', () => {
  const at = (settings: ReturnType<typeof framing>, zoom: number, x: number, y: number) =>
    zoomBackgroundAt(64, 36, 128, 72, settings, zoom, x, y);
  const imageFraction = (settings: ReturnType<typeof framing>, x: number, y: number) => {
    const rect = backgroundImageRect(64, 36, 128, 72, settings);
    return [(x - rect.x) / rect.width, (y - rect.y) / rect.height];
  };
  const zoomed = at(framing(100, 50, 50), 200, 16, 9);
  assert.deepEqual(zoomed, framing(200, 25, 25));
  assert.deepEqual(imageFraction(zoomed, 16, 9), imageFraction(framing(100, 50, 50), 16, 9));
  assert.deepEqual(at(framing(100, 50, 50), 300, 32, 18), framing(300, 50, 50), 'The center zooms in place');
  assert.deepEqual(at(framing(400, 0, 0), 200, 64, 36), framing(200, 0, 0), 'Zooming out stops at the frame edges');
  assert.deepEqual(at(framing(200, 10, 90), 100, 5, 5), framing(100, 50, 50), 'Without slack the image is centered');
  assert.equal(at(framing(100, 50, 50), 1000, 0, 0).backgroundZoom, 400);
  assert.equal(at(framing(150, 50, 50), 10, 0, 0).backgroundZoom, 100);
});

test('the prior FPS-only switch migrates to the combined quality policy without losing its choice', () => {
  const { limitQuality: _limit, ...legacy } = defaults();
  for (const mode of CAMERA_EFFECT_MODES) {
    for (const limitFpsTo30 of [false, true]) {
      const restored = restoreCameraEffectSettings({
        ...legacy, mode, limitFpsTo30, keyColor: '#808080', keyTolerance: 31, backgroundSource: 'image',
      });
      assert.deepEqual(restored, {
        ...defaults(), mode, limitQuality: limitFpsTo30, keyColor: '#808080', keyTolerance: 31, backgroundSource: 'image',
      });
      assert.equal('limitFpsTo30' in restored, false);
      assert.equal('maxFps' in restored, false);
    }
  }
  for (const limitQuality of [false, true]) {
    assert.equal(restoreCameraEffectSettings({
      ...legacy, limitQuality, limitFpsTo30: !limitQuality, maxFps: 15,
    }).limitQuality, limitQuality, 'A valid canonical choice takes precedence over valid legacy fields');
  }
});

test('FPS migration never repairs malformed settings or ignores an invalid explicit choice', () => {
  const { limitQuality: _limit, ...legacy } = defaults();
  for (const maxFps of [undefined, null, '15', 0, 4, 25, NaN, Infinity]) {
    assert.throws(() => restoreCameraEffectSettings({ ...legacy, maxFps }), isSettingsError);
    assert.throws(() => restoreCameraEffectSettings({ ...defaults(), maxFps }), isSettingsError);
  }
  assert.throws(() => restoreCameraEffectSettings(legacy), isSettingsError);
  assert.throws(() => restoreCameraEffectSettings({ ...legacy, maxFps: 15, limitFpsTo30: 'false' }), isSettingsError);
  assert.throws(() => restoreCameraEffectSettings({ ...legacy, maxFps: 15, mode: 'unknown' }), isSettingsError);
  for (const invalid of [undefined, null, 0, 'true']) {
    assert.throws(() => restoreCameraEffectSettings({ ...legacy, limitFpsTo30: invalid }), isSettingsError);
    assert.throws(() => restoreCameraEffectSettings({ ...legacy, limitFpsTo30: true, limitQuality: invalid }), isSettingsError);
  }
});

test('effect cadence follows the selected profile unless the combined quality limit is enabled', () => {
  for (const fps of [12, 20, 24, 30, 60, 120]) {
    assert.equal(cameraEffectFrameRate(fps, false), fps);
    assert.equal(cameraEffectFrameRate(fps, true), Math.min(fps, 30));
  }
  for (const fps of [0, -1, NaN, Infinity]) {
    assert.throws(() => cameraEffectFrameRate(fps, false), isSettingsError);
    assert.throws(() => cameraEffectFrameRate(fps, true), isSettingsError);
  }
});

test('image-size defaults remain bounded while explicit output profiles are not unconditionally capped', () => {
  assert.deepEqual(fitCameraEffectSize(3840, 2160), { width: 1280, height: 720 });
  assert.deepEqual(fitCameraEffectSize(1920, 1080, 1920, 1080), { width: 1920, height: 1080 });
  assert.deepEqual(fitCameraEffectSize(3840, 2160, 3840, 2160), { width: 3840, height: 2160 });
  assert.deepEqual(fitCameraEffectSize(1920, 1080, 640, 480), { width: 640, height: 360 });
  assert.deepEqual(fitCameraEffectSize(640, 360, 1920, 1080), { width: 640, height: 360 });
  assert.deepEqual(fitCameraEffectSize(1, 1, 1920, 1080), { width: 1, height: 1 });
  assert.deepEqual(fitCameraEffectSize(1, 180, 1920, 1080), { width: 1, height: 180 });
  assert.deepEqual(fitCameraEffectSize(1080, 1920), { width: 404, height: 720 });
  assert.deepEqual(fitCameraEffectSize(321, 181), { width: 320, height: 180 });
  for (const [width, height] of [[0, 100], [0.5, 100], [-1, 2], [NaN, 100], [Infinity, 100]]) {
    assert.throws(() => fitCameraEffectSize(width, height), CameraEffectError);
  }
});

test('dragging moves the picture with the finger, stops at its edges and leaves a full axis alone', () => {
  const start = framing(200, 50, 50);
  const before = backgroundImageRect(160, 90, 320, 180, start);
  const moved = backgroundImageRect(160, 90, 320, 180, moveBackground(160, 90, 320, 180, start, 30, -12));
  assert.deepEqual([moved.x - before.x, moved.y - before.y], [30, -12]);
  assert.equal(moveBackground(160, 90, 320, 180, start, 5000, -5000).backgroundPositionX, 0);
  assert.equal(moveBackground(160, 90, 320, 180, start, 5000, -5000).backgroundPositionY, 100);
  const wide = moveBackground(160, 90, 640, 180, framing(100, 20, 80), 16, 40);
  assert.equal(Math.round(wide.backgroundPositionX), 10);
  assert.equal(wide.backgroundPositionY, 80);
});

test('a new picture starts centered, and removing it never brings the real background back', () => {
  const image = { ...defaults(), mode: 'image' as const, backgroundZoom: 220, backgroundPositionX: 10, backgroundPositionY: 90 };
  assert.deepEqual(settingsForNewBackground(image), { ...defaults(), mode: 'image' });
  assert.equal(settingsWithoutBackground(image).mode, 'color');
  const chroma = settingsWithoutBackground({ ...defaults(), mode: 'chroma', backgroundSource: 'image' });
  assert.deepEqual([chroma.mode, chroma.backgroundSource], ['chroma', 'color']);
});
