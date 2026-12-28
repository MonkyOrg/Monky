import { ATTENTION_CUE_MS } from '@monky/client-core';
import { reportNotice, type NoticeAction } from '../components/feedback';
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

/**
 * What the app tells the person on its own, as the desktop's notices: an event
 * they care about started, someone in the call called their attention, a
 * moderator turned their microphone or audio off. Each rings as the desktop does.
 */
export function bindLiveNotices(): () => void {
  /** When the chime last started, so calls from several people at once ring once. */
  let lastCue = Number.NEGATIVE_INFINITY;
  const unbind = [
    monky.bus.on('community.event_started', notice => {
      if (!notice) return;
      playCue('chat_message');
      reportNotice({ message: t('community.started', { event: notice.title, server: notice.serverName }), icon: 'event', visibleMs: 7000 });
    }),
    monky.bus.on('voice.attention_received', event => {
      if (!event) return;
      const now = Date.now();
      if (now - lastCue >= ATTENTION_CUE_MS) {
        lastCue = now;
        playCue('attention');
        haptic('heavy');
      }
      reportNotice({ title: t('attention.title', { name: event.nickname }), icon: 'notifications-active', ...attentionPrompt() });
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
