import { Permission, type ProtocolErrorCode, type SlashCommand, type UserSummary } from '@monky/shared';
import {
  commandVoiceContextKey as coreCommandVoiceContextKey, commandVoiceError as coreCommandVoiceError,
  type BotVoiceContext as CoreBotVoiceContext,
} from '@monky/client-core';
import type { NetworkClient } from '../core/NetworkClient';
import { sessionManager, type ServerSession } from '../core/SessionManager';
import type { ServerStore } from '../stores/serverStore';
import { voiceStore } from '../stores/voiceStore';

export interface BotVoiceContext {
  session: ServerSession;
  channelId: string;
  user: UserSummary;
}

/** The account may be in voice on another device. Only this connection counts. */
export function getBotVoiceContext(): BotVoiceContext | null {
  const channelId = voiceStore.currentVoiceChannelId;
  const key = voiceStore.voiceSessionKey;
  const session = key ? sessionManager.get(key) : undefined;
  const user = session?.serverStore.currentUser;
  if (!channelId || !session || session.client.getStatus() !== 'CONNECTED' || !user?.sessionId) return null;
  if (session.participants.get(user.sessionId)?.voiceState?.channelId !== channelId) return null;
  const channel = session.serverStore.getChannel(channelId);
  if (!channel || channel.type !== 'VOICE' ||
      !session.serverStore.hasPermission(Permission.VIEW_CHANNEL, channelId)) return null;
  return { session, channelId, user };
}

/** This connection's call, as the core's voice rules read it; null when the call is elsewhere or absent. */
function voiceContextOf(client: NetworkClient, server: ServerStore): { core: CoreBotVoiceContext; context: BotVoiceContext } | null {
  const context = getBotVoiceContext();
  const sessionId = context?.user.sessionId;
  if (!context || !sessionId || context.session.client !== client || context.session.serverStore !== server) return null;
  return { core: { channelId: context.channelId, sessionId }, context };
}

export function commandVoiceError(
  command: Pick<SlashCommand, 'botId' | 'voiceRequirement'>, client: NetworkClient, server: ServerStore,
): ProtocolErrorCode | undefined {
  const voice = voiceContextOf(client, server);
  return coreCommandVoiceError(command, voice?.core ?? null, voice?.context.session.participants ?? { getSessionsOfUser: () => [] });
}

/** Choices/previews are bound to the room and connection that authorized them. */
export function commandVoiceContextKey(command: Pick<SlashCommand, 'botId' | 'voiceRequirement'>, client: NetworkClient, server: ServerStore): string {
  const voice = voiceContextOf(client, server);
  return coreCommandVoiceContextKey(command, voice?.core ?? null, voice?.context.session.participants ?? { getSessionsOfUser: () => [] },
    { sessionKey: client.sessionKey, connectionId: client.getConnectionId() });
}
