const FEATURE = 'voice-soft-mute';

export interface SoftMuteContext {
  isSelf: boolean;
  isBot: boolean;
  /** Mute Members on the server whose menu is open. */
  canMuteMembers: boolean;
  /** Features negotiated with that server. */
  features: readonly string[] | undefined;
  /** The person's devices in a call on that server. */
  targetVoiceStates: ReadonlyArray<{ isMuted: boolean }>;
}

/**
 * "Mutar microfone" on someone's menu: offered for another person in a call,
 * to whoever may mute members; shown but unavailable when every device of
 * theirs in a call is already muted.
 */
export function softMuteOption(context: SoftMuteContext): 'hidden' | 'available' | 'already-muted' {
  if (context.isSelf || context.isBot || !context.canMuteMembers || context.features?.includes(FEATURE) !== true
    || context.targetVoiceStates.length === 0) return 'hidden';
  return context.targetVoiceStates.every(state => state.isMuted) ? 'already-muted' : 'available';
}
