import { CAMERA_EFFECT_ERROR_TEXTS } from '@monky/client-core';
import { t } from '../i18n';
import { cameraCaptureError } from './cameraEffects';

export function cameraEffectErrorMessage(error: unknown): string {
  return t(CAMERA_EFFECT_ERROR_TEXTS[cameraCaptureError(error).code]);
}
