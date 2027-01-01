import { audioMuteStatus, type AudioMuteState, type AudioMuteStatus } from '@monky/client-core';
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

/** `showMicrophone` off leaves the microphone out where the row has nothing to say about it. */
function muteStatus(state: AudioMuteState, showMicrophone: boolean): AudioMuteStatus {
  const status = audioMuteStatus(state, afkChannelIdOf(serverStore.serverDetails));
  return showMicrophone ? status : { ...status, mic: null };
}

/** The same states the icons show, as words: part of the name a screen reader gives a person's row. */
export function audioMuteLabels(state: AudioMuteState, { showMicrophone = true }: { showMicrophone?: boolean } = {}): string[] {
  const status = muteStatus(state, showMicrophone);
  return [status.mic && t(status.mic.text), status.audio && t(status.audio.text), status.listening ? t('botVoice.listening') : undefined]
    .filter((label): label is string => !!label);
}

export function renderAudioMuteIndicators(state: AudioMuteState,
  { size = 14, showMicrophone = true }: { size?: IconSize; showMicrophone?: boolean } = {}): string {
  const { mic, audio, listening } = muteStatus(state, showMicrophone);
  return (mic ? renderAudioStateIcon(mic.blocked ? 'mic' : 'mic_off', mic.blocked, size, t(mic.text)) : '')
    + (audio ? renderAudioStateIcon(audio.blocked ? 'headphones' : 'headset_off', audio.blocked, size, t(audio.text)) : '')
    + (listening
      ? `<span class="bot-voice-listening" role="status" title="${escapeHtml(t('botVoice.listeningDescription'))}"><span class="material-symbols-outlined md-${size}" aria-hidden="true">hearing</span><span>${escapeHtml(t('botVoice.listening'))}</span></span>`
      : '');
}
