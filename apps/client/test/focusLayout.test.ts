import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activeFocusLayout, clampShare, FLOAT_SHARE, focusLayoutBlock, nearestCorner, screenFirst, swapTiles,
} from '../src/renderer/utils/focusLayout';

const isScreen = (key: string) => key.includes(':screen:');

test('a layout that does not fit what is in focus falls back to the automatic one', () => {
  assert.equal(focusLayoutBlock('side', ['a:camera']), 'needs-two');
  assert.equal(activeFocusLayout('side', ['a:camera']), 'auto');
  assert.equal(activeFocusLayout('side', ['a:camera', 'miniapp:x']), 'side');
  assert.equal(focusLayoutBlock('floating', ['a:camera', 'miniapp:x']), 'miniapp');
  assert.equal(activeFocusLayout('floating', ['a:camera', 'miniapp:x']), 'auto');
  assert.equal(activeFocusLayout('floating', ['a:camera', 'a:screen:1']), 'floating');
});

test('swapping keeps every other tile where it was', () => {
  assert.deepEqual(swapTiles(['a', 'b', 'c'], 'c', 'a'), ['c', 'b', 'a']);
});

test('a screen goes behind the floating cameras, unless one is there already', () => {
  assert.deepEqual(screenFirst(['a:camera', 'b:camera', 'a:screen:1'], isScreen), ['a:screen:1', 'b:camera', 'a:camera']);
  assert.deepEqual(screenFirst(['a:screen:1', 'a:screen:2'], isScreen), ['a:screen:1', 'a:screen:2']);
  assert.deepEqual(screenFirst(['a:camera', 'b:camera'], isScreen), ['a:camera', 'b:camera']);
  assert.deepEqual(screenFirst([], isScreen), []);
});

test('a dropped tile goes to the corner of the quarter it was dropped in', () => {
  const box = { left: 100, top: 50, width: 200, height: 100 };
  assert.equal(nearestCorner(110, 60, box), 'top-left');
  assert.equal(nearestCorner(290, 60, box), 'top-right');
  assert.equal(nearestCorner(110, 140, box), 'bottom-left');
  assert.equal(nearestCorner(900, 900, box), 'bottom-right');
});

test('a saved share outside its range, or damaged, is brought back', () => {
  assert.equal(clampShare(9, FLOAT_SHARE), FLOAT_SHARE.max);
  assert.equal(clampShare(0, FLOAT_SHARE), FLOAT_SHARE.min);
  assert.equal(clampShare(Number.NaN, FLOAT_SHARE), FLOAT_SHARE.initial);
  assert.equal(clampShare('0.3', FLOAT_SHARE), FLOAT_SHARE.initial);
});
