const FEATURE = 'voice-attention';

export interface CallAttentionContext {
  isSelf: boolean;
  isBot: boolean;
  /** Features negotiated with the server of the call being viewed. */
  features: readonly string[] | undefined;
  /** Channel ids are unique per server, so "same channel" also means the menu shows the server hosting the call. */
  myVoiceChannelId: string | null;
  /** Voice channels the person's devices are in. */
  targetVoiceChannelIds: readonly string[];
}

/** Whether "Chamar a atenção" shows on someone's menu: another person, in the same call as you. */
export function canCallAttention(context: CallAttentionContext): boolean {
  const channel = context.myVoiceChannelId;
  return !context.isSelf && !context.isBot && channel !== null &&
    context.features?.includes(FEATURE) === true && context.targetVoiceChannelIds.includes(channel);
}

export interface ReceivedAttentionContext {
  /** The "Receber chamadas de atenção" setting. */
  enabled: boolean;
  /** Server the call arrived from, and the channel it names. */
  origin: string | null;
  channelId: string;
  /** The call this device is in now. */
  voiceSessionKey: string | null;
  currentVoiceChannelId: string | null;
}

/**
 * Whether a call that arrived still rings: turned on here, and about the call
 * this device is in now. One that crossed a channel switch is dropped.
 */
export function acceptsAttentionCall(context: ReceivedAttentionContext): boolean {
  return context.enabled && context.origin !== null && context.origin === context.voiceSessionKey &&
    context.channelId === context.currentVoiceChannelId;
}
