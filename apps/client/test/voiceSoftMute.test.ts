import assert from 'node:assert/strict';
import { test } from 'node:test';
import { softMuteOption, type SoftMuteContext } from '../src/renderer/core/voiceSoftMuteEligibility';

function context(overrides: Partial<SoftMuteContext> = {}): SoftMuteContext {
  return {
    isSelf: false,
    isBot: false,
    permitted: true,
    features: ['voice-soft-mute'],
    targetVoiceStates: [{ isMuted: false, isDeafened: false }],
    ...overrides,
  };
}

test('"Mutar microfone" and "Ensurdecer" are offered for another person in a call, to whoever holds the permission', () => {
  for (const action of ['mute', 'deafen'] as const) {
    assert.equal(softMuteOption(action, context()), 'available');
    assert.equal(softMuteOption(action, context({ isSelf: true })), 'hidden');
    assert.equal(softMuteOption(action, context({ isBot: true })), 'hidden', 'a bot is restricted by the server mute');
    assert.equal(softMuteOption(action, context({ permitted: false })), 'hidden');
    assert.equal(softMuteOption(action, context({ features: [] })), 'hidden', 'server without the feature');
    assert.equal(softMuteOption(action, context({ targetVoiceStates: [] })), 'hidden', 'person not in a call');
  }
});

test('a person already muted or deafened on every device in a call shows the option as unavailable', () => {
  const muted = { isMuted: true, isDeafened: false };
  const deafened = { isMuted: true, isDeafened: true };
  const open = { isMuted: false, isDeafened: false };
  assert.equal(softMuteOption('mute', context({ targetVoiceStates: [muted] })), 'already');
  assert.equal(softMuteOption('mute', context({ targetVoiceStates: [{ isMuted: false, isDeafened: true }] })), 'already',
    'a deafened device has its microphone off');
  assert.equal(softMuteOption('mute', context({ targetVoiceStates: [muted, open] })), 'available');
  assert.equal(softMuteOption('deafen', context({ targetVoiceStates: [muted] })), 'available', 'muted still hears');
  assert.equal(softMuteOption('deafen', context({ targetVoiceStates: [deafened] })), 'already');
});
