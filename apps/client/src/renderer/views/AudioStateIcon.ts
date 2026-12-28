import { isReceivingBotVoice, type VoiceParticipantState } from '@monky/shared';
import { t } from '../i18n';
import { escapeHtml } from '../utils/html';
import { serverStore } from '../stores/serverStore';
import { afkChannelIdOf } from '../utils/voiceRooms';

type AudioIcon = 'mic' | 'mic_off' | 'keyboard_voice' | 'headphones' | 'headset_off';
type IconSize = 12 | 14 | 18 | 24;

export function renderAudioStateIcon(icon: AudioIcon, blocked = false, size: IconSize = 18, label?: string): string {
  return `<span class="audio-state-icon${blocked ? ' audio-state-icon--blocked' : ''}${label ? ' audio-state-icon--status' : ''}" style="font-size: ${size}px;" ${label ? `role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"` : 'aria-hidden="true"'}>
    <span class="material-symbols-outlined" data-audio-icon aria-hidden="true">${icon}</span>
    <span class="material-symbols-outlined audio-state-block" data-audio-block aria-hidden="true" ${blocked ? '' : 'hidden'}>block</span>
  </span>`;
}

export function updateAudioStateIcon(container: HTMLElement, icon: AudioIcon, blocked: boolean): void {
  container.querySelector('.audio-state-icon')?.classList.toggle('audio-state-icon--blocked', blocked);
  const base = container.querySelector('[data-audio-icon]');
  if (base && base.textContent !== icon) base.textContent = icon;
  const badge = container.querySelector<HTMLElement>('[data-audio-block]');
  if (badge) badge.hidden = !blocked;
}

type AudioMuteState = {
  /** The participant's room: in the AFK room the server mute is labelled as such. */
  channelId?: string;
  isMuted: boolean;
  isDeafened: boolean;
  serverMuted?: boolean;
  serverDeafened?: boolean;
  permissionMuted?: boolean;
  receivesVoice?: boolean;
  botVoicePermissions?: VoiceParticipantState['botVoicePermissions'];
};

interface AudioMuteStatus {
  mic: { label: string; blocked: boolean } | null;
  audio: { label: string; blocked: boolean } | null;
  listening: boolean;
}

/** What someone's microphone and audio are going through, and how each is told. */
function audioMuteStatus(state: AudioMuteState, showMicrophone: boolean): AudioMuteStatus {
  const permissions = state.botVoicePermissions;
  const publishDenied = permissions?.publishRequested === true && !permissions.publish;
  const receiveDenied = permissions?.receiveRequested === true && !permissions.receive;
  const micBlocked = !!(state.serverMuted || state.serverDeafened || state.permissionMuted || publishDenied);
  const micMuted = state.isMuted || state.isDeafened || micBlocked;
  const audioBlocked = !!(state.serverDeafened || receiveDenied);
  const audioMuted = state.isDeafened || audioBlocked;
  const inAfkChannel = !!state.channelId && state.channelId === afkChannelIdOf(serverStore.serverDetails);
  const micLabel = publishDenied ? t('botVoice.publishDenied') : state.serverDeafened ? t('permissions.serverDeafened')
    : state.permissionMuted ? t(inAfkChannel ? 'afk.muted' : 'permissions.permissionMuted')
    : state.serverMuted ? t('permissions.serverMuted') : t('main.micMuted');
  const audioLabel = receiveDenied ? t('botVoice.receiveDenied')
    : t(state.serverDeafened ? 'permissions.serverDeafened' : 'main.audioMuted');
  return {
    mic: showMicrophone && micMuted ? { label: micLabel, blocked: micBlocked } : null,
    audio: audioMuted ? { label: audioLabel, blocked: audioBlocked } : null,
    listening: permissions?.receive === true && isReceivingBotVoice(state),
  };
}

/** The same states the icons show, as words: part of the name a screen reader gives a person's row. */
export function audioMuteLabels(state: AudioMuteState, { showMicrophone = true }: { showMicrophone?: boolean } = {}): string[] {
  const status = audioMuteStatus(state, showMicrophone);
  return [status.mic?.label, status.audio?.label, status.listening ? t('botVoice.listening') : undefined]
    .filter((label): label is string => !!label);
}

export function renderAudioMuteIndicators(state: AudioMuteState,
  { size = 14, showMicrophone = true }: { size?: IconSize; showMicrophone?: boolean } = {}): string {
  const { mic, audio, listening } = audioMuteStatus(state, showMicrophone);
  return (mic ? renderAudioStateIcon(mic.blocked ? 'mic' : 'mic_off', mic.blocked, size, mic.label) : '')
    + (audio ? renderAudioStateIcon(audio.blocked ? 'headphones' : 'headset_off', audio.blocked, size, audio.label) : '')
    + (listening
      ? `<span class="bot-voice-listening" role="status" title="${escapeHtml(t('botVoice.listeningDescription'))}"><span class="material-symbols-outlined md-${size}" aria-hidden="true">hearing</span><span>${escapeHtml(t('botVoice.listening'))}</span></span>`
      : '');
}
