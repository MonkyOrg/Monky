import { QUALITY_PRESETS, type QualityPresetType, type QualityProfile } from '@monky/shared';

export type NamedQuality = Exclude<QualityPresetType, 'CUSTOM'>;

/** The desktop's profiles, lightest first. */
export const QUALITY_NAMES: readonly NamedQuality[] = ['ECONOMIC', 'NORMAL', 'HIGH', 'GAMING', 'QHD', 'UHD', 'UHD120'];

/** What a phone starts on: 480p camera and 720p screen, kinder to mobile data than the desktop's default. */
export const DEFAULT_PHONE_QUALITY: NamedQuality = 'NORMAL';

/** Android's screen capture (react-native-webrtc) runs at 30 FPS, so the 60 and 120 FPS profiles stay on the desktop. */
const PHONE_CAPTURE_FPS = 30;
/** The voice keeps the bitrate the phone always sent, except on the profile made for a weak connection. */
const PHONE_VOICE_KBPS = 48;

export function isPhoneQuality(name: NamedQuality): boolean {
  return QUALITY_PRESETS[name].screenFps <= PHONE_CAPTURE_FPS;
}

export function restorePhoneQuality(value: unknown): NamedQuality {
  return QUALITY_NAMES.find(name => name === value && isPhoneQuality(name)) ?? DEFAULT_PHONE_QUALITY;
}

export function phoneQualityProfile(name: NamedQuality): QualityProfile {
  const profile = QUALITY_PRESETS[name];
  return name === 'ECONOMIC' ? profile : { ...profile, audioBitrateKbps: Math.max(PHONE_VOICE_KBPS, profile.audioBitrateKbps) };
}
