// What the phone does with a track it captured once no call sends it any more.
const assert = require('node:assert/strict');
const test = require('node:test');
const { releaseTrack } = require('../src/platform/media.ts');

test('a track react-native-webrtc captured is released, not only stopped: its native capture and service go with it', () => {
  const calls = [];
  const track = { stop() { calls.push('stop'); }, release() { calls.push(['release', this]); } };
  releaseTrack(track);
  assert.deepEqual(calls, ['stop', ['release', track]], 'the pixels stop first, then the native capture is freed');
});

test('a track without a release, as a browser hands out, is only stopped', () => {
  let stopped = 0;
  releaseTrack({ stop() { stopped++; } });
  assert.equal(stopped, 1);
});
