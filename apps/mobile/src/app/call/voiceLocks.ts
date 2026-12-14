import { t } from '../../i18n';
import type { MobileCall } from './MobileCall';

/**
 * Why a call control can't be used right now, shown when it is touched: a locked control
 * never stays silent (AGENTS.md: nunca oculte uma opção, explique por quê).
 */

/** Why the microphone can't be turned on in `call`, or undefined when it can. */
export function microphoneLock(call: MobileCall): string | undefined {
  if (call.moderation.permissionMuted) return t('call.permissionMuted');
  if (call.moderation.serverMuted) return t('call.serverMuted');
  if (call.microphoneMissing) return t('call.listenOnly');
  return undefined;
}

/** Why the sound can't be turned back on in `call`, or undefined when it can. */
export function headphonesLock(call: MobileCall): string | undefined {
  return call.moderation.serverDeafened ? t('call.serverDeafened') : undefined;
}

/** Why holding push to talk sends nothing: the microphone is locked, or this person switched it off. */
export function pushToTalkLock(call: MobileCall): string | undefined {
  return microphoneLock(call) ?? (call.isMuted ? t('call.pushToTalkMuted') : undefined);
}

/** Why the speaker can't be turned off: this phone has no earpiece (a tablet, the emulator) and no headset on. */
export function speakerLock(call: MobileCall): string | undefined {
  return call.route === 'speaker' && !call.canLeaveSpeaker ? t('call.speakerOnly') : undefined;
}

/** Why the camera can't be flipped: there is no camera on to flip. */
export function flipCameraLock(call: MobileCall): string | undefined {
  return call.camera ? undefined : t('call.flipCameraOff');
}
