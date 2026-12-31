import { ProtocolErrorCode } from '@monky/shared';

const FEATURE = 'voice-invite';

export interface VoiceInviteContext {
  isSelf: boolean;
  isBot: boolean;
  /** Features negotiated with the server being viewed. */
  features: readonly string[] | undefined;
  /** Voice channel this device is in on the server being viewed, or null. */
  myVoiceChannelId: string | null;
  /** The server's AFK room, where nobody is called to. */
  afkChannelId: string | null | undefined;
  /** Online on this server, as far as this person may know. */
  isOnline: boolean;
  /** Voice channels the person's devices are in, among the ones this person may see. */
  targetVoiceChannelIds: readonly string[];
}

/**
 * Why someone cannot be called to your voice channel right now, or null when they can.
 * `hidden` is for whoever the action never applies to: yourself, a bot, or someone already with you.
 */
export type VoiceInviteBlock = 'hidden' | 'server' | 'not-in-voice' | 'afk' | 'offline' | 'in-voice';

export function voiceInviteBlock(context: VoiceInviteContext): VoiceInviteBlock | null {
  if (context.isSelf || context.isBot) return 'hidden';
  const channel = context.myVoiceChannelId;
  if (channel !== null && context.targetVoiceChannelIds.includes(channel)) return 'hidden';
  if (context.features?.includes(FEATURE) !== true) return 'server';
  if (channel === null) return 'not-in-voice';
  if (channel === context.afkChannelId) return 'afk';
  if (!context.isOnline) return 'offline';
  return context.targetVoiceChannelIds.length > 0 ? 'in-voice' : null;
}

/** What the caller is told when an invitation is refused. */
export function voiceInviteFailure(code: string | undefined): 'wait' | 'unavailable' {
  return code === ProtocolErrorCode.RATE_LIMITED ? 'wait' : 'unavailable';
}

export interface ReceivedVoiceInviteContext {
  /** The "Receber chamadas de atenção" setting. */
  enabled: boolean;
  /** Whether this device sees the channel on the server the invitation came from. */
  channelVisible: boolean;
  /** Whether this device is already in that channel. */
  alreadyThere: boolean;
}

/** Whether an invitation that arrived is still worth showing. */
export function acceptsVoiceInvite(context: ReceivedVoiceInviteContext): boolean {
  return context.enabled && context.channelVisible && !context.alreadyThere;
}