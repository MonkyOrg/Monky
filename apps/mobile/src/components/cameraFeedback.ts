import { CAMERA_EFFECT_ERROR_TEXTS, CameraEffectError } from '@monky/client-core';
import { t } from '../i18n';
import { reportError } from './feedback';

const nameOf = (error: unknown): unknown => typeof error === 'object' && error !== null ? Reflect.get(error, 'name') : undefined;

/** What the person reads when the camera, or its effect, does not work. */
export function cameraErrorText(error: unknown): string {
  if (error instanceof CameraEffectError) return t(CAMERA_EFFECT_ERROR_TEXTS[error.code]);
  // react-native-webrtc's name for a camera the person did not allow.
  return t(nameOf(error) === 'SecurityError' ? 'cameraEffects.errorPermission' : 'call.cameraUnavailable');
}

/** Tells of a camera that did not start, or stopped by itself. A change the person overtook with another is no failure. */
export function reportCameraError(error: unknown): void {
  if (nameOf(error) !== 'AbortError') reportError(null, cameraErrorText(error));
}
