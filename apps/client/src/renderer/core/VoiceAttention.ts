import {
  MessageType,
  ProtocolErrorCode,
  type VoiceAttentionReceivedPayload,
  type VoiceAttentionSentPayload,
} from '@monky/shared';
import { appEvents } from './EventBus';
import { ProtocolRequestError } from './NetworkClient';
import { sessionManager } from './SessionManager';
import { currentEventOrigin } from './sessionRouting';
import { ATTENTION_CUE_MS } from '@monky/client-core';
import { soundEffects } from './SoundEffects';
import { getVoiceControlModeration, toggleAudioDeafen, toggleMicrophoneMute } from './voiceControls';
import { acceptsAttentionCall } from './voiceAttentionEligibility';
import { settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';
import { reportError } from '../utils/feedback';
import { showAttentionNotice, showInfoToast, showSuccessToast, type ToastAction } from '../views/CopyToast';
import { t } from '../i18n';

function isReceived(value: unknown): value is VoiceAttentionReceivedPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.fromUserId === 'string' && typeof payload.nickname === 'string' && typeof payload.channelId === 'string';
}

/**
 * Both ends of "Chamar a atenção": calling someone in the same call, and being
 * called. A call rings even while muted or deafened, since app sounds are not
 * part of the call's audio, and the toast offers what the caller most likely
 * wants: turning the microphone or the audio back on.
 */
export class VoiceAttention {
  private unbind: (() => void) | null = null;
  /** When the chime last started, so calls from several people at once ring once. */
  private lastCueAt = Number.NEGATIVE_INFINITY;

  public start(): void {
    this.unbind ??= appEvents.on(`message.${MessageType.VOICE_ATTENTION_RECEIVED}`, (payload: unknown) => this.onReceived(payload));
  }

  public dispose(): void {
    this.unbind?.();
    this.unbind = null;
  }

  /** Sent through the server hosting the call: that is where both people are. */
  public async call(target: { id: string; nickname: string }): Promise<void> {
    const session = voiceStore.voiceSessionKey ? sessionManager.get(voiceStore.voiceSessionKey) : undefined;
    if (!session) {
      reportError(t('attention.unavailable'));
      return;
    }
    try {
      const sent = await session.client.sendRequest<VoiceAttentionSentPayload>(
        MessageType.VOICE_ATTENTION_SEND, { targetUserId: target.id });
      if (sent.outcome === 'disabled') showInfoToast(t('attention.disabled', { name: target.nickname }), 5000);
      else showSuccessToast(t('attention.sent', { name: target.nickname }));
    } catch (error: unknown) {
      if (error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.RATE_LIMITED) {
        showInfoToast(t('attention.wait'), 5000);
      } else {
        reportError(t('attention.unavailable'), { log: 'NETWORK', error });
      }
    }
  }

  private onReceived(value: unknown): void {
    if (!isReceived(value) || !acceptsAttentionCall({
      enabled: settingsStore.voiceAttentionEnabled,
      origin: currentEventOrigin(),
      channelId: value.channelId,
      voiceSessionKey: voiceStore.voiceSessionKey,
      currentVoiceChannelId: voiceStore.currentVoiceChannelId,
    })) return;
    const now = performance.now();
    if (now - this.lastCueAt >= ATTENTION_CUE_MS) {
      this.lastCueAt = now;
      soundEffects.play('attention');
    }
    showAttentionNotice({ title: t('attention.title', { name: value.nickname }), ...this.prompt() });
  }

  /** What the toast asks for, given how this person is in the call right now. */
  private prompt(): { message: string; action?: ToastAction } {
    const moderation = getVoiceControlModeration();
    if (voiceStore.isDeafened) {
      return {
        message: t('attention.deafened'),
        // Checked again on click: the state may have changed while the toast was up.
        action: moderation.serverDeafened ? undefined
          : { label: t('attention.undeafen'), run: () => { if (voiceStore.isDeafened) toggleAudioDeafen(); } },
      };
    }
    if (voiceStore.isMuted) {
      return {
        message: t('attention.muted'),
        action: moderation.muteReason ? undefined : {
          label: t('attention.unmute'),
          run: () => { if (voiceStore.isMuted && voiceStore.currentVoiceChannelId) toggleMicrophoneMute(); },
        },
      };
    }
    return { message: t('attention.inCall') };
  }
}

export const voiceAttention = new VoiceAttention();
