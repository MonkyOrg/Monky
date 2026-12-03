import type { SoftMuteAction } from '@monky/shared';

const FEATURE = 'voice-soft-mute';

export interface SoftMuteContext {
  isSelf: boolean;
  isBot: boolean;
  /** Mute Members (to mute) or Deafen Members (to deafen) on the server whose menu is open. */
  permitted: boolean;
  /** Features negotiated with that server. */
  features: readonly string[] | undefined;
  /** The person's devices in a call on that server. */
  targetVoiceStates: ReadonlyArray<{ isMuted: boolean; isDeafened: boolean }>;
}

/**
 * "Mutar microfone" and "Ensurdecer" on someone's menu: offered for another
 * person in a call, to whoever holds the permission; shown but unavailable
 * when every device of theirs in a call already is. A deafened device has its
 * microphone off too.
 */
export function softMuteOption(action: SoftMuteAction, context: SoftMuteContext): 'hidden' | 'available' | 'already' {
  if (context.isSelf || context.isBot || !context.permitted || context.features?.includes(FEATURE) !== true
    || context.targetVoiceStates.length === 0) return 'hidden';
  const already = context.targetVoiceStates.every(state => action === 'mute' ? state.isMuted || state.isDeafened : state.isDeafened);
  return already ? 'already' : 'available';
}
