import { MessageType, type VoiceInviteReceivedPayload, type VoiceInviteSentPayload } from '@monky/shared';
import { acceptsVoiceInvite, voiceInviteFailure } from '@monky/client-core';
import { playAttentionCue } from './attentionCue';
import { appEvents } from './EventBus';
import { ProtocolRequestError } from './NetworkClient';
import { showServerSession } from './serverConnection';
import { sessionManager } from './SessionManager';
import { currentEventOrigin } from './sessionRouting';
import { settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';
import { errorMessage, reportError } from '../utils/feedback';
import { showInfoToast, showOfferNotice, showSuccessToast } from '../views/CopyToast';
import { t } from '../i18n';

/** Long enough to come back to the window after hearing the chime. */
const NOTICE_MS = 30_000;

function isReceived(value: unknown): value is VoiceInviteReceivedPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.fromUserId === 'string' && typeof payload.nickname === 'string' && typeof payload.channelId === 'string';
}

export interface VoiceInviteHost {
  /** Joins the room of a connected server, showing its stage when that server is on screen. */
  enterVoiceChannel(sessionKey: string, channelId: string): Promise<boolean>;
}

/**
 * Both ends of "Chamar para o canal de voz": calling someone who is online but
 * in no voice channel to the one this person is in, and being called. The
 * notice only offers to join; nothing enters a call without a click.
 */
export class VoiceInvite {
  private unbind: (() => void) | null = null;

  public start(host: VoiceInviteHost): void {
    this.unbind ??= appEvents.on(`message.${MessageType.VOICE_INVITE_RECEIVED}`, (payload: unknown) => this.onReceived(payload, host));
  }

  public dispose(): void {
    this.unbind?.();
    this.unbind = null;
  }

  /** Sent through the server hosting the call; it decides which channel that is. */
  public async call(target: { id: string; nickname: string }): Promise<void> {
    const session = voiceStore.voiceSessionKey ? sessionManager.get(voiceStore.voiceSessionKey) : undefined;
    const channel = session?.serverStore.getChannel(voiceStore.currentVoiceChannelId ?? '');
    if (!session || !channel) {
      reportError(t('voiceInvite.unavailable'));
      return;
    }
    try {
      const sent = await session.client.sendRequest<VoiceInviteSentPayload>(
        MessageType.VOICE_INVITE_SEND, { targetUserId: target.id });
      if (sent.outcome === 'disabled') showInfoToast(t('voiceInvite.disabled', { name: target.nickname }), 5000);
      else showSuccessToast(t('voiceInvite.sent', { name: target.nickname, channel: channel.name }));
    } catch (error: unknown) {
      const failure = voiceInviteFailure(error instanceof ProtocolRequestError ? error.code : undefined);
      if (failure === 'wait') showInfoToast(t('voiceInvite.wait'), 5000);
      else reportError(t('voiceInvite.unavailable'), { log: 'NETWORK', error });
    }
  }

  private onReceived(value: unknown, host: VoiceInviteHost): void {
    const sessionKey = currentEventOrigin();
    const session = sessionKey ? sessionManager.get(sessionKey) : undefined;
    if (!session || !isReceived(value)) return;
    const channel = session.serverStore.getChannel(value.channelId);
    if (!channel || !acceptsVoiceInvite({
      enabled: settingsStore.voiceAttentionEnabled,
      channelVisible: channel.type === 'VOICE',
      alreadyThere: voiceStore.voiceSessionKey === session.key && voiceStore.currentVoiceChannelId === channel.id,
    })) return;
    playAttentionCue();
    showOfferNotice({
      title: t('voiceInvite.title', { name: value.nickname }),
      message: t('voiceInvite.message', { channel: channel.name, server: session.serverStore.serverDetails?.name ?? '' }),
      icon: 'notifications_active',
      actions: [
        { label: t('voiceInvite.join'), run: () => void this.join(session.key, channel.id, host) },
        { label: t('voiceInvite.dismiss'), run: () => {} },
      ],
    }, NOTICE_MS);
  }

  /** The room may have closed, or the server dropped, while the notice was up. */
  private async join(sessionKey: string, channelId: string, host: VoiceInviteHost): Promise<void> {
    const session = sessionManager.get(sessionKey);
    if (session?.client.getStatus() !== 'CONNECTED' || !session.serverStore.getChannel(channelId)) {
      reportError(t('voiceInvite.gone'));
      return;
    }
    if (sessionManager.isHome() || sessionManager.getActiveKey() !== sessionKey) showServerSession(sessionKey);
    try {
      await host.enterVoiceChannel(sessionKey, channelId);
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'AbortError') return;
      reportError(errorMessage(error, t('voiceJoin.failedTitle')), { log: 'CONNECTION', error });
    }
  }
}

export const voiceInvite = new VoiceInvite();