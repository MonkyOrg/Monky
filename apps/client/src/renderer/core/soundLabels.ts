import type { AppSoundKey } from '@monky/shared';
import { t, type TranslationKey } from '../i18n';

/** The name of each app sound, wherever it is shown: settings, a server's pack and its audit log. */
export const SOUND_LABEL_KEYS: Readonly<Record<AppSoundKey, TranslationKey>> = {
  mic_mute: 'sounds.micMute',
  mic_unmute: 'sounds.micUnmute',
  deafen: 'sounds.deafen',
  undeafen: 'sounds.undeafen',
  join_voice: 'sounds.joinVoice',
  leave_voice: 'sounds.leaveVoice',
  screen_share_start: 'sounds.screenShareStart',
  screen_share_stop: 'sounds.screenShareStop',
  chat_message: 'sounds.chatMessage',
  ptt_press: 'sounds.pttPress',
  ptt_release: 'sounds.pttRelease',
  reconnecting: 'sounds.reconnecting',
  attention: 'sounds.attention',
};

/**
 * Rótulos dos efeitos sonoros, resolvidos no idioma ativo a cada chamada (#16)
 * — por isso é uma função, e não um objeto constante.
 */
export function getSoundLabels(): Record<AppSoundKey, string> {
  const labels: Record<AppSoundKey, string> = { ...SOUND_LABEL_KEYS };
  for (const [key, label] of Object.entries(SOUND_LABEL_KEYS) as Array<[AppSoundKey, TranslationKey]>) labels[key] = t(label);
  return labels;
}
