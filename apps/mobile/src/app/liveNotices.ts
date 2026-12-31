import { ATTENTION_CUE_MS } from '@monky/client-core';
import { reportError, reportNotice, type NoticeAction } from '../components/feedback';
import { t } from '../i18n';
import { haptic } from './haptics';
import { monky } from './monky';
import { playCue } from './sounds';

/** What the toast asks for, given how this person is in the call: turning the audio or the microphone back on. */
function attentionPrompt(): { message: string; action?: NoticeAction } {
  const call = monky.call;
  if (call?.isDeafened) {
    return {
      message: t('attention.deafened'),
      // Checked again on press: the state may have changed while the notice was up.
      action: call.moderation.serverDeafened ? undefined
        : { label: t('attention.undeafen'), run: () => { if (monky.call === call && call.isDeafened) call.setDeafened(false); } },
    };
  }
  if (call?.isMuted) {
    const held = call.moderation.serverMuted || call.moderation.permissionMuted;
    return {
      message: t('attention.muted'),
      action: held ? undefined : { label: t('attention.unmute'), run: () => { if (monky.call === call && call.isMuted) call.setMuted(false); } },
    };
  }
  return { message: t('attention.inCall') };
}

/** Long enough to pick the phone up after hearing the chime. */
const INVITE_VISIBLE_MS = 30_000;

/** Joins the room someone called this phone to; it may have closed, or the server dropped, while the notice was up. */
async function acceptInvite(key: string, channelId: string, openCall: () => void): Promise<void> {
  const session = monky.session(key);
  if (session?.client.getStatus() !== 'CONNECTED' || !session.stores.server.getChannel(channelId)) {
    return reportError(null, t('voiceInvite.gone'));
  }
  try {
    await monky.joinVoice(key, channelId);
    const call = monky.call;
    if (call?.session === session && call.channelId === channelId && !call.isEnded) openCall();
  } catch (error) {
    reportError(error, t('call.joinFailed'));
  }
}

/**
 * What the app tells the person on its own, as the desktop's notices: an event
 * they care about started, someone called their attention or
 * called them to a voice channel, a moderator turned their microphone or
 * audio off. Each rings as the desktop does.
 */
export function bindLiveNotices(openCall: () => void): () => void {
  /** When the chime last started, so calls from several people at once ring once. */
  let lastCue = Number.NEGATIVE_INFINITY;
  const chime = (): void => {
    const now = Date.now();
    if (now - lastCue < ATTENTION_CUE_MS) return;
    lastCue = now;
    playCue('attention');
    haptic('heavy');
  };
  const unbind = [
    monky.bus.on('community.event_started', notice => {
      if (!notice) return;
      playCue('chat_message');
      reportNotice({ message: t('community.started', { event: notice.title, server: notice.serverName }), icon: 'event', visibleMs: 7000 });
    }),
    monky.bus.on('voice.attention_received', event => {
      if (!event) return;
      chime();
      reportNotice({ title: t('attention.title', { name: event.nickname }), icon: 'notifications-active', ...attentionPrompt() });
    }),
    monky.bus.on('voice.invite_received', event => {
      const server = event && monky.session(event.key)?.stores.server;
      const channel = event && server?.getChannel(event.channelId);
      if (!event || !server || !channel) return;
      chime();
      reportNotice({
        title: t('voiceInvite.title', { name: event.nickname }),
        message: t('voiceInvite.message', { channel: channel.name, server: server.serverDetails?.name ?? '' }),
        icon: 'notifications-active',
        visibleMs: INVITE_VISIBLE_MS,
        actions: [
          { label: t('voiceInvite.join'), run: () => void acceptInvite(event.key, channel.id, openCall) },
          { label: t('voiceInvite.dismiss'), run: () => undefined },
        ],
      });
    }),
    monky.bus.on('voice.soft_muted', event => {
      const call = monky.call;
      if (!event || !call) return;
      const deafen = event.action === 'deafen';
      const canUndo = (): boolean => monky.call === call && !call.isEnded && (deafen
        ? call.isDeafened && !call.moderation.serverDeafened
        : call.isMuted && !call.isDeafened && !call.moderation.serverMuted && !call.moderation.permissionMuted);
      reportNotice({
        icon: deafen ? 'headset-off' : 'mic-off',
        title: t(deafen ? 'softMute.titleDeafen' : 'softMute.title', { name: event.nickname }),
        message: t(deafen ? 'softMute.messageDeafen' : 'softMute.message'),
        action: canUndo() ? {
          label: t(deafen ? 'attention.undeafen' : 'attention.unmute'),
          run: () => { if (canUndo()) { if (deafen) call.setDeafened(false); else call.setMuted(false); } },
        } : undefined,
      });
    }),
  ];
  return () => unbind.forEach(off => off());
}
