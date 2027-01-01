import type { WebSocket } from 'ws';
import {
  LIMITS, MessageType, ProtocolErrorCode, voiceAttentionPreferenceSchema, voiceAttentionSendSchema,
  type ServerMessage, type VoiceAttentionReceivedPayload, type VoiceAttentionSentPayload,
} from '@monky/shared';
import type { ClientSession, SignedInSession } from '../ClientSession';
import { route, type Route } from '../routing/MessageRouter';
import { PairCooldown } from './PairCooldown';

const FEATURE = 'voice-attention';

export interface VoiceAttentionHost {
  /** Voice channel of one connection, or null when it is not in a call. */
  voiceChannelOf(sessionId: string): string | null;
  sessionsOfUser(userId: string): ClientSession[];
  send(ws: WebSocket, message: ServerMessage): void;
  sendError(ws: WebSocket, code: ProtocolErrorCode, message: string, requestId?: string): void;
}

/**
 * "Chamar a atenção": someone in a voice channel plays a cue on the app of
 * another person in the same channel, even when that person is muted or
 * deafened. Each device decides whether it receives the calls; when none of
 * the person's devices in the call does, the caller is told so.
 *
 * Nothing is stored beyond the cooldown between the same two people.
 */
export class VoiceAttentionHandler {
  private readonly cooldown: PairCooldown;

  constructor(private readonly host: VoiceAttentionHost, now: () => number = () => Date.now()) {
    this.cooldown = new PairCooldown(LIMITS.VOICE_ATTENTION_COOLDOWN_MS, now);
  }

  routes(): Route[] {
    const unavailable = {
      when: (session: ClientSession) => !session.protocol?.features.includes(FEATURE),
      message: 'Chamar a atenção exige um cliente e servidor atualizados.',
    };
    return [
      route({
        types: [MessageType.VOICE_ATTENTION_SEND], unavailable,
        schema: { type: voiceAttentionSendSchema, message: 'Pedido inválido.' },
        handle: ({ session, payload, requestId }) => this.callAttention(session, payload.targetUserId, requestId),
      }),
      route({
        types: [MessageType.VOICE_ATTENTION_PREFERENCE], unavailable,
        schema: { type: voiceAttentionPreferenceSchema, message: 'Preferência inválida.' },
        handle: ({ session, payload }) => { session.voiceAttentionOff = !payload.enabled; },
      }),
    ];
  }

  callAttention(caller: SignedInSession, targetUserId: string, requestId?: string): void {
    const channelId = this.channelOf(caller);
    const inCall = channelId && targetUserId !== caller.user.id
      ? this.host.sessionsOfUser(targetUserId).filter(target => !target.isBot
        && target.protocol?.features.includes(FEATURE) === true && this.channelOf(target) === channelId)
      : [];
    if (!channelId || inCall.length === 0) {
      this.host.sendError(caller.ws, ProtocolErrorCode.PERMISSION_DENIED,
        'Não é possível chamar a atenção desta pessoa agora.', requestId);
      return;
    }
    const receiving = inCall.filter(target => !target.voiceAttentionOff);
    if (receiving.length === 0) {
      this.reply(caller, 'disabled', requestId);
      return;
    }

    if (!this.cooldown.take(caller.user.id, targetUserId)) {
      this.host.sendError(caller.ws, ProtocolErrorCode.RATE_LIMITED,
        'Você acabou de chamar a atenção desta pessoa. Aguarde um pouco.', requestId);
      return;
    }

    this.reply(caller, 'delivered', requestId);
    const received: VoiceAttentionReceivedPayload = { fromUserId: caller.user.id, nickname: caller.user.nickname, channelId };
    for (const target of receiving) {
      this.host.send(target.ws, { type: MessageType.VOICE_ATTENTION_RECEIVED, payload: received });
    }
  }

  private channelOf(session: ClientSession): string | null {
    return session.sessionId ? this.host.voiceChannelOf(session.sessionId) : null;
  }

  private reply(caller: ClientSession, outcome: VoiceAttentionSentPayload['outcome'], requestId?: string): void {
    this.host.send(caller.ws, {
      type: MessageType.VOICE_ATTENTION_SENT, requestId,
      payload: { outcome } satisfies VoiceAttentionSentPayload,
    });
  }
}
