import assert from 'node:assert/strict';
import { test } from 'node:test';
import { softMuteOption, type SoftMuteContext } from '../src/renderer/core/voiceSoftMuteEligibility';

function context(overrides: Partial<SoftMuteContext> = {}): SoftMuteContext {
  return {
    isSelf: false,
    isBot: false,
    canMuteMembers: true,
    features: ['voice-soft-mute'],
    targetVoiceStates: [{ isMuted: false }],
    ...overrides,
  };
}

test('"Mutar microfone" is offered for another person in a call, to whoever may mute members', () => {
  assert.equal(softMuteOption(context()), 'available');
  assert.equal(softMuteOption(context({ isSelf: true })), 'hidden');
  assert.equal(softMuteOption(context({ isBot: true })), 'hidden', 'a bot is muted by the server mute');
  assert.equal(softMuteOption(context({ canMuteMembers: false })), 'hidden');
  assert.equal(softMuteOption(context({ features: [] })), 'hidden', 'server without the feature');
  assert.equal(softMuteOption(context({ targetVoiceStates: [] })), 'hidden', 'person not in a call');
});

test('a person already muted on every device in a call shows the option as unavailable', () => {
  assert.equal(softMuteOption(context({ targetVoiceStates: [{ isMuted: true }] })), 'already-muted');
  assert.equal(softMuteOption(context({ targetVoiceStates: [{ isMuted: true }, { isMuted: false }] })), 'available');
});
