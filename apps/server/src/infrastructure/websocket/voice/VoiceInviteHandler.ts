import type { WebSocket } from 'ws';
import {
  LIMITS, MessageType, ProtocolErrorCode, voiceInviteSendSchema,
  type ServerMessage, type VoiceInviteReceivedPayload, type VoiceInviteSentPayload,
} from '@monky/shared';
import type { ChannelService } from '../../../application/services/ChannelService';
import type { ClientSession, SignedInSession } from '../ClientSession';
import { route, type Route } from '../routing/MessageRouter';
import { PairCooldown } from './PairCooldown';

const FEATURE = 'voice-invite';

export interface VoiceInviteHost {
  readonly channels: Pick<ChannelService, 'canUserAccessChannel' | 'getAfkChannelId'>;
  /** Voice channel of one connection, or null when it is not in a call. */
  voiceChannelOf(sessionId: string): string | null;
  sessionsOfUser(userId: string): ClientSession[];
  isCurrentSession(session: ClientSession): boolean;
  send(ws: WebSocket, message: ServerMessage): void;
  sendError(ws: WebSocket, code: ProtocolErrorCode, message: string, requestId?: string): void;
}

/**
 * "Chamar para o canal de voz": someone in a voice channel invites a person
 * who is online and in none to join them. The channel is always the caller's
 * own, and only a person who may see it is invited, so a private room is never
 * revealed. Each device follows its "Chamar a atenção" preference.
 *
 * Nobody is moved: the invited app decides whether to join, with an ordinary
 * VOICE_JOIN. Nothing is stored beyond the cooldown between the same two people.
 */
export class VoiceInviteHandler {
  private readonly cooldown: PairCooldown;

  constructor(private readonly host: VoiceInviteHost, now: () => number = () => Date.now()) {
    this.cooldown = new PairCooldown(LIMITS.VOICE_INVITE_COOLDOWN_MS, now);
  }

  routes(): Route[] {
    return [
      route({
        types: [MessageType.VOICE_INVITE_SEND],
        unavailable: {
          when: (session: ClientSession) => !session.protocol?.features.includes(FEATURE),
          message: 'Chamar para o canal de voz exige um cliente e servidor atualizados.',
        },
        schema: { type: voiceInviteSendSchema, message: 'Pedido inválido.' },
        handle: ({ session, payload, requestId }) => this.invite(session, payload.targetUserId, requestId),
      }),
    ];
  }

  async invite(caller: SignedInSession, targetUserId: string, requestId?: string): Promise<void> {
    const channelId = this.channelOf(caller);
    const allowed = channelId !== null && targetUserId !== caller.user.id
      && channelId !== await this.host.channels.getAfkChannelId()
      && await this.host.channels.canUserAccessChannel(targetUserId, channelId);
    // Read after the access checks: either of them may have changed rooms meanwhile.
    if (!this.host.isCurrentSession(caller)) return;
    const devices = allowed && this.channelOf(caller) === channelId ? this.invitableDevices(targetUserId) : [];
    if (channelId === null || devices.length === 0) {
      // The same answer for every reason, so it tells nothing about an invisible person or their access.
      this.host.sendError(caller.ws, ProtocolErrorCode.PERMISSION_DENIED,
        'Não é possível chamar esta pessoa para o canal de voz agora.', requestId);
      return;
    }
    const receiving = devices.filter(device => !device.voiceAttentionOff);
    if (receiving.length === 0) {
      this.reply(caller, 'disabled', requestId);
      return;
    }
    if (!this.cooldown.take(caller.user.id, targetUserId)) {
      this.host.sendError(caller.ws, ProtocolErrorCode.RATE_LIMITED,
        'Você acabou de chamar esta pessoa. Aguarde um pouco.', requestId);
      return;
    }

    this.reply(caller, 'delivered', requestId);
    const received: VoiceInviteReceivedPayload = { fromUserId: caller.user.id, nickname: caller.user.nickname, channelId };
    for (const device of receiving) {
      this.host.send(device.ws, { type: MessageType.VOICE_INVITE_RECEIVED, payload: received });
    }
  }

  /** The person's devices that take invitations, or none while any of them is in a call or they appear offline. */
  private invitableDevices(userId: string): ClientSession[] {
    const devices = this.host.sessionsOfUser(userId);
    if (devices.some(device => device.isBot || device.invisible || this.channelOf(device) !== null)) return [];
    return devices.filter(device => device.protocol?.features.includes(FEATURE) === true);
  }

  private channelOf(session: ClientSession): string | null {
    return session.sessionId ? this.host.voiceChannelOf(session.sessionId) : null;
  }

  private reply(caller: ClientSession, outcome: VoiceInviteSentPayload['outcome'], requestId?: string): void {
    this.host.send(caller.ws, {
      type: MessageType.VOICE_INVITE_SENT, requestId,
      payload: { outcome } satisfies VoiceInviteSentPayload,
    });
  }
}