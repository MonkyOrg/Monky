import type { CoreTextKey } from '../i18n/text';

export interface VoiceModeRoute {
  data: CoreTextKey;
  p2p: CoreTextKey;
  sfu: CoreTextKey;
}

const route = (data: CoreTextKey, p2p: CoreTextKey, sfu: CoreTextKey = p2p): VoiceModeRoute => ({ data, p2p, sfu });

/** Where each kind of data goes in each voice mode; only the call's media changes with it. */
export const VOICE_MODE_ROUTES: readonly VoiceModeRoute[] = [
  route('voiceMode.rowAudio', 'voiceMode.directPeers', 'voiceMode.viaServer'),
  route('voiceMode.rowVideo', 'voiceMode.directPeers', 'voiceMode.viaServer'),
  route('voiceMode.rowScreen', 'voiceMode.directPeers', 'voiceMode.viaServer'),
  route('voiceMode.rowChat', 'voiceMode.viaServer'),
  route('voiceMode.rowAttachments', 'voiceMode.storedServer'),
  route('voiceMode.rowSignaling', 'voiceMode.viaServer'),
  route('voiceMode.rowProfiles', 'voiceMode.storedServer'),
  route('voiceMode.rowConfig', 'voiceMode.storedServer'),
  route('voiceMode.rowPresence', 'voiceMode.viaServer'),
];
