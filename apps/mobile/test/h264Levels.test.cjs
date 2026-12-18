// The phone's mediasoup-client matches the router's codecs with this app's own copy of h264-profile-level-id.
const assert = require('node:assert/strict');
const test = require('node:test');
const h264 = require('h264-profile-level-id');

test('the phone reads the router\'s H.264 Main at Level 6, so the desktop\'s screens can be matched at all', () => {
  // The SFU router offers Main as 4d003c (Level 6); unpatched, the library refuses it and every Main screen was unwatchable.
  assert.equal(h264.parseProfileLevelId('4d003c')?.level, 60);
  const receiver = { 'profile-level-id': '42e01f', 'level-asymmetry-allowed': 1, 'packetization-mode': 1 };
  const router = { 'profile-level-id': '42e03c', 'level-asymmetry-allowed': 1, 'packetization-mode': 1 };
  assert.equal(h264.generateProfileLevelIdStringForAnswer(receiver, router), '42e01f');
});
