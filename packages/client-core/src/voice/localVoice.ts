/** What the member switched on their own side of the call. */
export interface LocalVoiceSwitches {
  readonly isMuted: boolean;
  readonly isDeafened: boolean;
  /** Whether the microphone was already muted when deafen turned on, so leaving deafen keeps it so (#74). */
  readonly mutedBeforeDeafen: boolean;
}

/** What the server imposes on the member in the call. */
export interface VoiceModeration {
  readonly serverMuted: boolean;
  readonly serverDeafened: boolean;
  /** Speak is denied in the room, or it is the AFK room. */
  readonly permissionMuted: boolean;
}

/** Deafen silences the microphone too; leaving it opens the microphone only if deafen was what closed it. */
export function withDeafen(switches: LocalVoiceSwitches, deafened: boolean): LocalVoiceSwitches {
  if (deafened === switches.isDeafened) return switches;
  if (deafened) return { isMuted: true, isDeafened: true, mutedBeforeDeafen: switches.isMuted };
  return { isMuted: switches.mutedBeforeDeafen ? switches.isMuted : false, isDeafened: false, mutedBeforeDeafen: switches.mutedBeforeDeafen };
}

/** Opening the microphone while deafened also brings the sound back: nobody talks without hearing. */
export function withMute(switches: LocalVoiceSwitches, muted: boolean): LocalVoiceSwitches {
  if (!muted && switches.isDeafened) return { isMuted: false, isDeafened: false, mutedBeforeDeafen: false };
  return { ...switches, isMuted: muted };
}

/** Whether nothing the member says may be heard: muted or deafened, by themselves or by the server. */
export function isMicrophoneSilenced(switches: Pick<LocalVoiceSwitches, 'isMuted' | 'isDeafened'>, moderation: VoiceModeration): boolean {
  return switches.isMuted || switches.isDeafened || moderation.serverMuted || moderation.permissionMuted || moderation.serverDeafened;
}
