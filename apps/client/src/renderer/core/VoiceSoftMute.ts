import {
  MessageType, adminSoftMuteResultSchema, voiceSoftMutedSchema, type AdminSoftMuteUserPayload, type SoftMuteAction,
} from '@monky/shared';
import { appEvents } from './EventBus';
import type { NetworkClient } from './NetworkClient';
import { isAboutCurrentCall } from './currentCallEvent';
import { currentEventOrigin, emitOutsideRouting } from './sessionRouting';
import { getVoiceControlModeration, toggleAudioDeafen, toggleMicrophoneMute } from './voiceControls';
import { voiceStore } from '../stores/voiceStore';
import { reportError } from '../utils/feedback';
import { showInfoToast, showSoftMuteNotice, showSuccessToast, type ToastAction } from '../views/CopyToast';
import { t } from '../i18n';

/**
 * Both ends of "Mutar microfone" and "Ensurdecer" (voice-soft-mute): a
 * moderator turning off someone's microphone or audio, and this device being
 * muted or deafened. It is the person's own mute or deafen, as if they had
 * pressed the button: unlike the server ones, nothing stops them from turning
 * it back on.
 */
export class VoiceSoftMute {
  private unbind: (() => void) | null = null;

  public start(): void {
    this.unbind ??= appEvents.on(`message.${MessageType.VOICE_SOFT_MUTED}`, (payload: unknown) => this.onReceived(payload));
  }

  public dispose(): void {
    this.unbind?.();
    this.unbind = null;
  }

  /** Sent through the server whose menu was open, where the moderator holds the permission. */
  public async apply(client: NetworkClient, target: { id: string; nickname: string }, action: SoftMuteAction): Promise<void> {
    const deafen = action === 'deafen';
    try {
      const response = await client.sendRequest<unknown>(MessageType.ADMIN_SOFT_MUTE_USER,
        { targetUserId: target.id, action } satisfies AdminSoftMuteUserPayload);
      const result = adminSoftMuteResultSchema.safeParse(response);
      if (!result.success) throw new Error('Invalid soft mute result.');
      if (result.data.outcome === 'already') {
        showInfoToast(t(deafen ? 'softMute.alreadyDeafened' : 'softMute.alreadyMuted', { name: target.nickname }));
      } else {
        showSuccessToast(t(deafen ? 'softMute.sentDeafen' : 'softMute.sent', { name: target.nickname }));
      }
    } catch (error: unknown) {
      reportError(t(deafen ? 'softMute.unavailableDeafen' : 'softMute.unavailable'), { log: 'NETWORK', error });
    }
  }

  private onReceived(value: unknown): void {
    const parsed = voiceSoftMutedSchema.safeParse(value);
    if (!parsed.success) return;
    const { nickname, channelId, action } = parsed.data;
    const origin = currentEventOrigin();
    const current = (): boolean => isAboutCurrentCall({
      origin, channelId, voiceSessionKey: voiceStore.voiceSessionKey, currentVoiceChannelId: voiceStore.currentVoiceChannelId,
    });
    if (!current()) return;
    // The microphone and its store are global: their events must not repaint a background server.
    emitOutsideRouting(() => {
      if (!current()) return;
      if (action === 'deafen') this.deafen(nickname, current);
      else this.mute(nickname, current);
    });
  }

  private mute(nickname: string, current: () => boolean): void {
    if (voiceStore.isMuted) return;
    toggleMicrophoneMute();
    if (!voiceStore.isMuted) return;
    // Only offered when nothing else holds the microphone, such as a server mute or the audio being off.
    const canUndo = (): boolean => current() && voiceStore.isMuted && !voiceStore.isDeafened
      && !getVoiceControlModeration().muteReason;
    this.notify('mic_off', t('softMute.title', { name: nickname }), t('softMute.message'),
      canUndo() ? { label: t('attention.unmute'), run: () => { if (canUndo()) toggleMicrophoneMute(); } } : undefined);
  }

  private deafen(nickname: string, current: () => boolean): void {
    if (voiceStore.isDeafened) return;
    toggleAudioDeafen();
    if (!voiceStore.isDeafened) return;
    const canUndo = (): boolean => current() && voiceStore.isDeafened && !getVoiceControlModeration().serverDeafened;
    this.notify('headset_off', t('softMute.titleDeafen', { name: nickname }), t('softMute.messageDeafen'),
      canUndo() ? { label: t('attention.undeafen'), run: () => { if (canUndo()) toggleAudioDeafen(); } } : undefined);
  }

  /** The undo is checked again on click: the person may have turned it on already, or left the call. */
  private notify(icon: 'mic_off' | 'headset_off', title: string, message: string, action: ToastAction | undefined): void {
    showSoftMuteNotice({ icon, title, message, action });
  }
}

export const voiceSoftMute = new VoiceSoftMute();
