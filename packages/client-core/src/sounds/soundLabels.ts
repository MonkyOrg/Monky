import type { AppSoundKey } from '@monky/shared';
import type { CoreTextKey } from '../i18n/text';

/** The name of each app sound, wherever it is shown: settings, a server's pack and its audit log. */
export const SOUND_LABEL_KEYS: Readonly<Record<AppSoundKey, CoreTextKey>> = {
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
