import { CameraEffectError, isHexColor, type CameraEffectSettings } from '@monky/client-core';

export {
  CAMERA_EFFECT_MODES,
  CAMERA_PERSON_FOCUS,
  DEFAULT_CAMERA_EFFECT_SETTINGS,
  CAMERA_EFFECT_LIMITS,
  CameraEffectError,
  isCameraEffectMode,
  restoreCameraEffectSettings,
  needsCameraProcessing,
  CAMERA_FRAMING_KEYS,
  isCameraFramingPatch,
  backgroundImageRect,
  moveBackground,
  zoomBackgroundAt,
  cameraEffectFrameRate,
  needsPersonSegmentation,
  needsBackgroundImage,
  fitCameraEffectSize,
  isHexColor,
  type CameraEffectMode,
  type CameraBackgroundSource,
  type CameraPersonFocus,
  type CameraEffectSettings,
  type CameraEffectErrorCode,
  type CameraBackgroundFraming,
  type CameraImageRect,
} from '@monky/client-core';

/**
 * Admits camera frames at a target rate from their own capture timestamps (ms), so late
 * or batched delivery never changes the cadence and no frame is duplicated.
 */
export class CameraFrameAdmission {
  private nextAt = -Infinity;

  public reset(): void {
    this.nextAt = -Infinity;
  }

  public admit(now: number, fps: number): boolean {
    const interval = 1000 / fps;
    if (now + Math.min(1, interval / 10) < this.nextAt) return false;
    this.nextAt = Number.isFinite(this.nextAt)
      ? this.nextAt + (Math.floor(Math.max(0, now - this.nextAt) / interval) + 1) * interval
      : now + interval;
    return true;
  }
}

export function smoothStep(low: number, high: number, value: number): number {
  if (high <= low) return value >= high ? 1 : 0;
  const amount = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return amount * amount * (3 - 2 * amount);
}

export function writePersonMask(
  confidence: Float32Array,
  rgba: Uint8ClampedArray,
  threshold: number,
  softness: number,
): void {
  if (rgba.length !== confidence.length * 4) throw new CameraEffectError('processing');
  const low = threshold / 100 - softness / 100;
  const high = threshold / 100 + softness / 100;
  for (let index = 0; index < confidence.length; index++) {
    const value = confidence[index];
    if (!Number.isFinite(value)) throw new CameraEffectError('processing');
    const offset = index * 4;
    rgba[offset] = 255;
    rgba[offset + 1] = 255;
    rgba[offset + 2] = 255;
    rgba[offset + 3] = Math.round(smoothStep(low, high, value) * 255);
  }
}

export function stabilizePersonMask(current: Float32Array, previous: Float32Array | null): Float32Array {
  if (!previous || previous.length !== current.length) previous = new Float32Array(current);
  for (let index = 0; index < current.length; index++) {
    const value = current[index];
    if (!Number.isFinite(value)) throw new CameraEffectError('processing');
    // Smooth uncertain stationary edges, but follow motion immediately to avoid trails.
    const stable = Math.abs(value - previous[index]) < 0.12 && value > 0.05 && value < 0.95;
    previous[index] = stable ? previous[index] * 0.6 + value * 0.4 : value;
  }
  return previous;
}

/** Chromatic keys tolerate lighting changes; neutral keys also distinguish brightness. */
export function applyChromaKey(rgba: Uint8ClampedArray, settings: CameraEffectSettings): void {
  if (!isHexColor(settings.keyColor)) throw new CameraEffectError('settings');
  if (rgba.length % 4 !== 0) throw new CameraEffectError('processing');
  const keyR = parseInt(settings.keyColor.slice(1, 3), 16);
  const keyG = parseInt(settings.keyColor.slice(3, 5), 16);
  const keyB = parseInt(settings.keyColor.slice(5, 7), 16);
  const keySum = keyR + keyG + keyB;
  const neutralKey = Math.max(keyR, keyG, keyB) - Math.min(keyR, keyG, keyB) < 16;
  const red = neutralKey ? 0 : keyR / keySum;
  const green = neutralKey ? 0 : keyG / keySum;
  const blue = neutralKey ? 0 : keyB / keySum;
  const tolerance = settings.keyTolerance / 100;
  const softness = settings.keySoftness / 100;
  const spill = settings.spillReduction / 100;
  for (let offset = 0; offset < rgba.length; offset += 4) {
    const r = rgba[offset];
    const g = rgba[offset + 1];
    const b = rgba[offset + 2];
    const sum = r + g + b;
    if (!neutralKey && (Math.max(r, g, b) < 8 || Math.max(r, g, b) - Math.min(r, g, b) < 12)) {
      rgba[offset + 3] = 255;
      continue;
    }
    // Normalizing gray RGB would make white, gray and black indistinguishable.
    // Absolute channel differences retain luminance and remain defined at black.
    const distance = neutralKey
      ? Math.max(Math.abs(r - keyR), Math.abs(g - keyG), Math.abs(b - keyB)) / 255
      : Math.hypot(r / sum - red, g / sum - green, b / sum - blue) / Math.SQRT2;
    const alpha = smoothStep(tolerance, tolerance + softness, distance);
    rgba[offset + 3] = Math.round(alpha * 255);
    if (!neutralKey && keyG > keyR && keyG > keyB && g > Math.max(r, b)) {
      const fringe = 1 - smoothStep(tolerance, tolerance + softness + 0.2, distance);
      rgba[offset + 1] = Math.round(g - (g - Math.max(r, b)) * spill * fringe);
    }
  }
}

export function cameraCaptureError(error: unknown): CameraEffectError {
  if (error instanceof CameraEffectError) return error;
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return new CameraEffectError('permission', { cause: error });
    }
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError' || error.name === 'NotReadableError') {
      return new CameraEffectError('device', { cause: error });
    }
  }
  return new CameraEffectError('camera', { cause: error });
}

export function cameraOperationCancelled(): DOMException {
  return new DOMException('Camera operation cancelled', 'AbortError');
}

export function isCameraOperationCancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
