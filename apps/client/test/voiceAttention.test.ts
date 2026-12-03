import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acceptsAttentionCall, canCallAttention, type CallAttentionContext, type ReceivedAttentionContext,
} from '../src/renderer/core/voiceAttentionEligibility';

function caller(overrides: Partial<CallAttentionContext> = {}): CallAttentionContext {
  return {
    isSelf: false,
    isBot: false,
    features: ['voice-attention'],
    myVoiceChannelId: 'voice-1',
    targetVoiceChannelIds: ['voice-1'],
    ...overrides,
  };
}

test('"Chamar a atenção" shows only for another person in the same call', () => {
  assert.equal(canCallAttention(caller()), true);
  assert.equal(canCallAttention(caller({ isSelf: true })), false);
  assert.equal(canCallAttention(caller({ isBot: true })), false);
  assert.equal(canCallAttention(caller({ features: [] })), false, 'server without the feature');
  assert.equal(canCallAttention(caller({ myVoiceChannelId: null })), false, 'caller not in a call');
  assert.equal(canCallAttention(caller({ targetVoiceChannelIds: ['voice-2'] })), false, 'person in another call');
  assert.equal(canCallAttention(caller({ targetVoiceChannelIds: [] })), false, 'person not in a call');
  assert.equal(canCallAttention(caller({ targetVoiceChannelIds: ['voice-2', 'voice-1'] })), true, 'any device in the call counts');
});

function received(overrides: Partial<ReceivedAttentionContext> = {}): ReceivedAttentionContext {
  return {
    enabled: true, origin: 'server-a', channelId: 'voice-1', voiceSessionKey: 'server-a', currentVoiceChannelId: 'voice-1',
    ...overrides,
  };
}

test('a call rings only when turned on and about the call this device is in now', () => {
  assert.equal(acceptsAttentionCall(received()), true);
  assert.equal(acceptsAttentionCall(received({ enabled: false })), false, 'turned off in the settings');
  assert.equal(acceptsAttentionCall(received({ origin: 'server-b' })), false, 'from a server this device is not calling on');
  assert.equal(acceptsAttentionCall(received({ origin: null, voiceSessionKey: null })), false);
  assert.equal(acceptsAttentionCall(received({ currentVoiceChannelId: 'voice-2' })), false, 'crossed a channel switch');
  assert.equal(acceptsAttentionCall(received({ currentVoiceChannelId: null })), false, 'left the call meanwhile');
});
