import {
  MessageType, adminSoftMuteResultSchema, voiceSoftMutedSchema, type AdminSoftMuteUserPayload,
} from '@monky/shared';
import { appEvents } from './EventBus';
import type { NetworkClient } from './NetworkClient';
import { isAboutCurrentCall } from './currentCallEvent';
import { currentEventOrigin, emitOutsideRouting } from './sessionRouting';
import { getVoiceControlModeration, toggleMicrophoneMute } from './voiceControls';
import { voiceStore } from '../stores/voiceStore';
import { reportError } from '../utils/feedback';
import { showInfoToast, showMicrophoneMutedNotice, showSuccessToast } from '../views/CopyToast';
import { t } from '../i18n';

/**
 * Both ends of "Mutar microfone" (voice-soft-mute): a moderator turning off
 * someone's microphone, and this device being muted. The mute is the
 * person's own, as if they had pressed the button: unlike the server mute,
 * nothing stops them from turning it back on.
 */
export class VoiceSoftMute {
  private unbind: (() => void) | null = null;

  public start(): void {
    this.unbind ??= appEvents.on(`message.${MessageType.VOICE_SOFT_MUTED}`, (payload: unknown) => this.onMuted(payload));
  }

  public dispose(): void {
    this.unbind?.();
    this.unbind = null;
  }

  /** Sent through the server whose menu was open, where the moderator holds Mute Members. */
  public async mute(client: NetworkClient, target: { id: string; nickname: string }): Promise<void> {
    try {
      const response = await client.sendRequest<unknown>(MessageType.ADMIN_SOFT_MUTE_USER,
        { targetUserId: target.id } satisfies AdminSoftMuteUserPayload);
      const result = adminSoftMuteResultSchema.safeParse(response);
      if (!result.success) throw new Error('Invalid soft mute result.');
      if (result.data.outcome === 'already-muted') showInfoToast(t('softMute.alreadyMuted', { name: target.nickname }));
      else showSuccessToast(t('softMute.sent', { name: target.nickname }));
    } catch (error: unknown) {
      reportError(t('softMute.unavailable'), { log: 'NETWORK', error });
    }
  }

  private onMuted(value: unknown): void {
    const parsed = voiceSoftMutedSchema.safeParse(value);
    if (!parsed.success) return;
    const { nickname, channelId } = parsed.data;
    const origin = currentEventOrigin();
    const current = (): boolean => isAboutCurrentCall({
      origin, channelId, voiceSessionKey: voiceStore.voiceSessionKey, currentVoiceChannelId: voiceStore.currentVoiceChannelId,
    });
    if (!current()) return;
    // The microphone and its store are global: their events must not repaint a background server.
    emitOutsideRouting(() => {
      if (!current() || voiceStore.isMuted) return;
      toggleMicrophoneMute();
      if (!voiceStore.isMuted) return;
      // Only offered when nothing else holds the microphone, such as a server mute or the audio being off.
      const canUnmute = (): boolean => current() && voiceStore.isMuted && !voiceStore.isDeafened
        && !getVoiceControlModeration().muteReason;
      showMicrophoneMutedNotice({
        title: t('softMute.title', { name: nickname }),
        message: t('softMute.message'),
        // Checked again on click: the person may have turned it on already, or left the call.
        action: canUnmute() ? { label: t('attention.unmute'), run: () => { if (canUnmute()) toggleMicrophoneMute(); } } : undefined,
      });
    });
  }
}

export const voiceSoftMute = new VoiceSoftMute();
