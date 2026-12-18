import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planDowngrade, skipsAutomaticOffer } from '../src/renderer/core/downgradePlan';

const newest = { stable: '42.33.1', beta: '42.34.0-beta' };

test('leaving a beta for a stable version turns the beta channel off; other moves keep the channel', () => {
  assert.equal(planDowngrade({ current: '42.34.0-beta', target: '42.33.1', betaChannel: true, newest }).betaChannel, false);
  assert.equal(planDowngrade({ current: '42.34.0-beta', target: '42.30.2-beta', betaChannel: true, newest }).betaChannel, true);
  assert.equal(planDowngrade({ current: '42.33.1', target: '42.30.2', betaChannel: true, newest }).betaChannel, true);
  assert.equal(planDowngrade({ current: '42.34.0-beta', target: '42.33.1', betaChannel: false, newest }).betaChannel, false);
});

test('the version left is skipped, and older apps are handed what their channel offers when it is not newer', () => {
  // A stable app checks GitHub's latest stable release, 42.33.1: older than the beta left, so it must not be offered.
  assert.deepEqual(planDowngrade({ current: '42.34.0-beta', target: '42.30.2', betaChannel: true, newest }),
    { skipThrough: '42.34.0-beta', betaChannel: false, dismissVersion: '42.33.1' });
  // On the beta channel 42.34.0-beta is offered: it is newer than the version left, so it may be offered again.
  assert.deepEqual(planDowngrade({ current: '42.33.1', target: '42.30.2', betaChannel: true, newest }),
    { skipThrough: '42.33.1', betaChannel: true, dismissVersion: null });
  assert.equal(planDowngrade({ current: '42.33.1', target: '42.30.2', betaChannel: false, newest }).dismissVersion, '42.33.1');
  assert.equal(planDowngrade({ current: '42.33.1', target: '42.30.2', betaChannel: false, newest: undefined }).dismissVersion, null);
});

test('the automatic check stays quiet up to the version left and offers anything newer', () => {
  assert.equal(skipsAutomaticOffer('42.33.1', null, '42.34.0-beta'), true);
  assert.equal(skipsAutomaticOffer('42.34.0-beta', null, '42.34.0-beta'), true);
  assert.equal(skipsAutomaticOffer('42.34.0', null, '42.34.0-beta'), false);
  assert.equal(skipsAutomaticOffer('42.34.0', '42.34.0', null), true, 'a dismissed banner stays dismissed');
  assert.equal(skipsAutomaticOffer('42.34.0', null, null), false);
});
