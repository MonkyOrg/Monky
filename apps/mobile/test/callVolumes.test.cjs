const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readVolume, readVolumes, withVolume, volumeOf, trackGain, setTrackVolume } = require('../src/app/call/volumes.ts');
const { restorePhoneQuality, phoneQualityProfile } = require('../src/app/call/phoneQuality.ts');
const { NO_ZOOM, clampZoom, zoomAround } = require('../src/app/zoom.ts');

test('saved volumes are kept between silent and twice as loud, and anything else is discarded', () => {
  assert.equal(readVolume(0), 0);
  assert.equal(readVolume(900), 200);
  assert.equal(readVolume('50'), 100);
  assert.deepEqual(readVolumes({ ana: 0, bia: 100, caio: 'x', duda: 150.4 }), { ana: 0, duda: 150 });
  assert.deepEqual(readVolumes([50]), {});
});

test('a person back at the normal volume is forgotten, and an unknown one plays at it', () => {
  assert.deepEqual(withVolume({ ana: 50, bia: 20 }, 'ana', 100), { bia: 20 });
  assert.equal(volumeOf({ ana: 0 }, 'ana'), 0);
  assert.equal(volumeOf({}, 'constructor'), 100);
});

test('the general volume multiplies the own one and reaches only audio tracks that take it', () => {
  assert.equal(trackGain(50, 200), 1);
  assert.equal(trackGain(200, 200), 4);
  assert.equal(trackGain(150, 0), 0);
  const calls = [];
  setTrackVolume({ kind: 'audio', _setVolume: gain => calls.push(gain) }, 0.5);
  setTrackVolume({ kind: 'video', _setVolume: gain => calls.push(gain) }, 0.5);
  setTrackVolume({ kind: 'audio' }, 0.5);
  assert.deepEqual(calls, [0.5]);
});

test('a phone only takes the qualities it can capture, and keeps the voice clear except on the lightest', () => {
  assert.equal(restorePhoneQuality('HIGH'), 'HIGH');
  assert.equal(restorePhoneQuality('UHD120'), 'NORMAL');
  assert.equal(restorePhoneQuality(null), 'NORMAL');
  assert.ok(phoneQualityProfile('NORMAL').audioBitrateKbps >= 48);
  assert.ok(phoneQualityProfile('ECONOMIC').audioBitrateKbps < 48);
});

test('zoom keeps what is under the fingers in place and never uncovers the view', () => {
  const zoomed = zoomAround(NO_ZOOM, 2, { x: 50, y: -20 }, 400, 200);
  assert.deepEqual(zoomed, { scale: 2, x: -50, y: 20 });
  assert.deepEqual(clampZoom({ scale: 2, x: 999, y: -999 }, 400, 200), { scale: 2, x: 200, y: -100 });
  assert.deepEqual(zoomAround(zoomed, 0.5, { x: 0, y: 0 }, 400, 200), { scale: 1, x: 0, y: 0 });
});
