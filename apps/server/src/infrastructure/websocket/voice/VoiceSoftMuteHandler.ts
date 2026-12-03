import type { WebSocket } from 'ws';
import {
  MessageType, Permission, ProtocolErrorCode, adminSoftMuteUserSchema,
  type AdminSoftMuteResultPayload, type ServerMessage, type SoftMuteAction, type VoiceParticipantState,
  type VoiceSoftMutedPayload,
} from '@monky/shared';
import type { ChannelService } from '../../../application/services/ChannelService';
import type { SignalingService } from '../../../application/services/SignalingService';
import type { ClientSession, SignedInSession } from '../ClientSession';
import { route, type Route } from '../routing/MessageRouter';

const FEATURE = 'voice-soft-mute';

/** The permission each action needs: the same ones as the server mute and deafen. */
const PERMISSION: Record<SoftMuteAction, Permission> = {
  mute: Permission.MUTE_MEMBERS,
  deafen: Permission.DEAFEN_MEMBERS,
};

/** Whether a device already has what the action would turn off. */
function alreadyApplied(state: VoiceParticipantState, action: SoftMuteAction): boolean {
  return action === 'mute' ? state.isMuted || state.isDeafened : state.isDeafened;
}

export interface VoiceSoftMuteHost {
  /** Voice room and personal mute of each connection in a call. */
  readonly signaling: Pick<SignalingService, 'getVoiceState'>;
  /** Whether the moderator sees the voice room, so a private room's members stay out of reach. */
  readonly channels: Pick<ChannelService, 'canUserAccessChannel'>;
  sessionsOfUser(userId: string): ClientSession[];
  isCurrentSession(session: ClientSession): boolean;
  requirePermission(session: ClientSession, permission: Permission, requestId?: string): Promise<boolean>;
  send(ws: WebSocket, message: ServerMessage): void;
  sendError(ws: WebSocket, code: ProtocolErrorCode, message: string, requestId?: string): void;
}

/**
 * "Mutar microfone" and "Ensurdecer" by a moderator (Mute Members, Deafen
 * Members): the person's app turns its microphone, or all the call's audio,
 * off as if they had done it themselves, so they can turn it back on whenever
 * they want. Unlike the server mute and deafen (ADMIN_MUTE_USER,
 * ADMIN_DEAFEN_USER), the server holds nothing: each device in a call is
 * asked, and what it applies is announced like any other change through
 * VOICE_STATE_UPDATE.
 */
export class VoiceSoftMuteHandler {
  constructor(private readonly host: VoiceSoftMuteHost) {}

  routes(): Route[] {
    return [
      route({
        types: [MessageType.ADMIN_SOFT_MUTE_USER],
        unavailable: {
          when: (session: ClientSession) => !session.protocol?.features.includes(FEATURE),
          message: 'Mutar ou ensurdecer alguém exige um cliente e servidor atualizados.',
        },
        schema: { type: adminSoftMuteUserSchema, message: 'Dados de moderação inválidos.' },
        handle: ({ session, payload, requestId }) => this.softMute(session, payload.targetUserId, payload.action, requestId),
      }),
    ];
  }

  async softMute(moderator: SignedInSession, targetUserId: string, action: SoftMuteAction, requestId?: string): Promise<void> {
    if (!(await this.host.requirePermission(moderator, PERMISSION[action], requestId))) return;
    const inCall: Array<{ target: ClientSession; channelId: string }> = [];
    if (targetUserId !== moderator.user.id) {
      for (const target of this.host.sessionsOfUser(targetUserId)) {
        const state = target.sessionId ? this.host.signaling.getVoiceState(target.sessionId) : null;
        if (!state || target.isBot || target.protocol?.features.includes(FEATURE) !== true) continue;
        if (await this.host.channels.canUserAccessChannel(moderator.user.id, state.channelId)) inCall.push({ target, channelId: state.channelId });
      }
    }
    if (!this.host.isCurrentSession(moderator)) return;
    if (inCall.length === 0) {
      // Not in a call, in a room the moderator cannot see, or on an app without the feature: one answer for all.
      this.host.sendError(moderator.ws, ProtocolErrorCode.PERMISSION_DENIED,
        'Não é possível fazer isso com esta pessoa agora.', requestId);
      return;
    }
    // Checked again now: a device may have muted itself, or changed rooms, while the rooms were checked.
    const pending = inCall.filter(({ target, channelId }) => {
      const state = target.sessionId ? this.host.signaling.getVoiceState(target.sessionId) : null;
      return state?.channelId === channelId && !alreadyApplied(state, action);
    });
    this.host.send(moderator.ws, {
      type: MessageType.ADMIN_SOFT_MUTE_RESULT, requestId,
      payload: { outcome: pending.length > 0 ? 'applied' : 'already' } satisfies AdminSoftMuteResultPayload,
    });
    for (const { target, channelId } of pending) {
      this.host.send(target.ws, {
        type: MessageType.VOICE_SOFT_MUTED,
        payload: {
          fromUserId: moderator.user.id, nickname: moderator.user.nickname, channelId, action,
        } satisfies VoiceSoftMutedPayload,
      });
    }
  }
}
