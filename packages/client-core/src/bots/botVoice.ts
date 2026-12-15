import { ProtocolErrorCode, type SlashCommand } from '@monky/shared';
import type { ParticipantManager } from '../state/ParticipantManager';

/**
 * Where this connection's own device is in a call: the voice room and the
 * device's session. The account may be in voice on another device; only this
 * connection counts, so an app passes null when its call is elsewhere.
 */
export interface BotVoiceContext {
  channelId: string;
  sessionId: string;
}

type VoiceRequirement = Pick<SlashCommand, 'botId' | 'voiceRequirement'>;
type CallRooms = Pick<ParticipantManager, 'getSessionsOfUser'>;

function otherBotRooms(command: VoiceRequirement, context: BotVoiceContext, participants: CallRooms): string[] {
  return participants.getSessionsOfUser(command.botId)
    .flatMap((participant) => participant.voiceState ? [participant.voiceState.channelId] : [])
    .filter((channelId) => channelId !== context.channelId);
}

/** Why a command that needs the caller in a call cannot run now, if it cannot. */
export function commandVoiceError(
  command: VoiceRequirement, context: BotVoiceContext | null, participants: CallRooms,
): ProtocolErrorCode | undefined {
  if (!command.voiceRequirement) return undefined;
  if (!context) return ProtocolErrorCode.BOT_VOICE_REQUIRED;
  if (command.voiceRequirement === 'same-bot-channel' && otherBotRooms(command, context, participants).length > 0) {
    return ProtocolErrorCode.BOT_VOICE_CHANNEL_MISMATCH;
  }
  return undefined;
}

/** Choices and previews are bound to the room and connection that authorized them. */
export function commandVoiceContextKey(
  command: VoiceRequirement, context: BotVoiceContext | null, participants: CallRooms,
  connection: { sessionKey: string; connectionId: string },
): string {
  if (!command.voiceRequirement) return '';
  if (!context) return `outside-voice:${command.voiceRequirement}`;
  // Joining the caller's room is part of playback, not a change of authorization.
  const rooms = command.voiceRequirement === 'same-bot-channel' ? otherBotRooms(command, context, participants).sort() : [];
  return JSON.stringify([command.voiceRequirement, connection.sessionKey, connection.connectionId, context.sessionId, context.channelId, rooms]);
}
