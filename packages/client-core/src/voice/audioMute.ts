import { isReceivingBotVoice, type VoiceParticipantState } from '@monky/shared';
import type { CoreTextKey } from '../i18n/text';

export type AudioMuteState = {
  channelId?: string;
  isMuted: boolean;
  isDeafened: boolean;
  serverMuted?: boolean;
  serverDeafened?: boolean;
  permissionMuted?: boolean;
  receivesVoice?: boolean;
  botVoicePermissions?: VoiceParticipantState['botVoicePermissions'];
};

/** `blocked` is a mute the person cannot undo alone: the server's, a missing permission, a bot's refused one. */
export interface AudioMute {
  text: CoreTextKey;
  blocked: boolean;
}

export interface AudioMuteStatus {
  mic: AudioMute | null;
  audio: AudioMute | null;
  listening: boolean;
}

/** What someone's microphone and audio are going through. In the AFK room the mute is told as the room's. */
export function audioMuteStatus(state: AudioMuteState, afkChannelId: string | null): AudioMuteStatus {
  const permissions = state.botVoicePermissions;
  const publishDenied = permissions?.publishRequested === true && !permissions.publish;
  const receiveDenied = permissions?.receiveRequested === true && !permissions.receive;
  const micBlocked = !!(state.serverMuted || state.serverDeafened || state.permissionMuted || publishDenied);
  const audioBlocked = !!(state.serverDeafened || receiveDenied);
  const inAfkChannel = !!state.channelId && state.channelId === afkChannelId;
  const micText: CoreTextKey = publishDenied ? 'botVoice.publishDenied' : state.serverDeafened ? 'permissions.serverDeafened'
    : state.permissionMuted ? (inAfkChannel ? 'afk.muted' : 'permissions.permissionMuted')
    : state.serverMuted ? 'permissions.serverMuted' : 'main.micMuted';
  const audioText: CoreTextKey = receiveDenied ? 'botVoice.receiveDenied'
    : state.serverDeafened ? 'permissions.serverDeafened' : 'main.audioMuted';
  return {
    mic: state.isMuted || state.isDeafened || micBlocked ? { text: micText, blocked: micBlocked } : null,
    audio: state.isDeafened || audioBlocked ? { text: audioText, blocked: audioBlocked } : null,
    listening: permissions?.receive === true && isReceivingBotVoice(state),
  };
}
