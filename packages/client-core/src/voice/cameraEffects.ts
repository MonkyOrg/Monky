import type { CoreTextKey } from '../i18n/text';
import { isHexColor } from '../profile/presence';

export const CAMERA_EFFECT_MODES = ['off', 'blur', 'color', 'image', 'chroma'] as const;
export type CameraEffectMode = typeof CAMERA_EFFECT_MODES[number];
export type CameraBackgroundSource = 'color' | 'image';
export const CAMERA_PERSON_FOCUS = ['all', 'main'] as const;
export type CameraPersonFocus = typeof CAMERA_PERSON_FOCUS[number];

export interface CameraEffectSettings {
  mode: CameraEffectMode;
  backgroundColor: string;
  backgroundSource: CameraBackgroundSource;
  blurRadius: number;
  personThreshold: number;
  edgeSoftness: number;
  keyColor: string;
  keyTolerance: number;
  keySoftness: number;
  spillReduction: number;
  limitQuality: boolean;
  /** Flips the transmitted video horizontally; the replacement background is not flipped. */
  mirror: boolean;
  personFocus: CameraPersonFocus;
  /** Percentage over the size that covers the frame (100 = cover). */
  backgroundZoom: number;
  /** CSS object-position percentages of the background image inside the frame. */
  backgroundPositionX: number;
  backgroundPositionY: number;
}

export const DEFAULT_CAMERA_EFFECT_SETTINGS: Readonly<CameraEffectSettings> = Object.freeze({
  mode: 'off',
  backgroundColor: '#263238',
  backgroundSource: 'color',
  blurRadius: 16,
  personThreshold: 55,
  edgeSoftness: 10,
  keyColor: '#00ff00',
  keyTolerance: 25,
  keySoftness: 10,
  spillReduction: 50,
  limitQuality: false,
  mirror: false,
  personFocus: 'all',
  backgroundZoom: 100,
  backgroundPositionX: 50,
  backgroundPositionY: 50,
});

export const CAMERA_BACKGROUND_ZOOM = Object.freeze({ min: 100, max: 400 });

/** What each adjustment accepts; the sliders of every app use these same ends. */
export const CAMERA_EFFECT_RANGES = Object.freeze({
  blurRadius: { min: 4, max: 32 },
  personThreshold: { min: 30, max: 90 },
  edgeSoftness: { min: 0, max: 20 },
  keyTolerance: { min: 5, max: 60 },
  keySoftness: { min: 1, max: 30 },
  spillReduction: { min: 0, max: 100 },
  backgroundZoom: CAMERA_BACKGROUND_ZOOM,
  backgroundPositionX: { min: 0, max: 100 },
  backgroundPositionY: { min: 0, max: 100 },
});

export const CAMERA_EFFECT_LIMITS = Object.freeze({
  maxWidth: 1280,
  maxHeight: 720,
  optionalFpsCap: 30,
  maxImageBytes: 8 * 1024 * 1024,
  maxStoredImageBytes: 2 * 1024 * 1024,
  maxImagePixels: 24 * 1024 * 1024,
  maxImageDimension: 8192,
});

export type CameraEffectErrorCode =
  | 'unsupported'
  | 'model'
  | 'processing'
  | 'imageMissing'
  | 'imageType'
  | 'imageSize'
  | 'imageDecode'
  | 'storage'
  | 'settings'
  | 'privacyBlocked'
  | 'permission'
  | 'device'
  | 'camera';

/** What the person reads for each failure; the camera is stopped in all of them. */
export const CAMERA_EFFECT_ERROR_TEXTS: Readonly<Record<CameraEffectErrorCode, CoreTextKey>> = Object.freeze({
  unsupported: 'cameraEffects.errorUnsupported',
  model: 'cameraEffects.errorModel',
  processing: 'cameraEffects.errorProcessing',
  imageMissing: 'cameraEffects.errorImageMissing',
  imageType: 'cameraEffects.errorImageType',
  imageSize: 'cameraEffects.errorImageSize',
  imageDecode: 'cameraEffects.errorImageDecode',
  storage: 'cameraEffects.errorStorage',
  settings: 'cameraEffects.errorSettings',
  privacyBlocked: 'cameraEffects.errorPrivacyBlocked',
  permission: 'cameraEffects.errorPermission',
  device: 'cameraEffects.errorDevice',
  camera: 'cameraEffects.errorCamera',
});

export class CameraEffectError extends Error {
  public constructor(public readonly code: CameraEffectErrorCode, options?: ErrorOptions) {
    super(`Camera effect: ${code}`, options);
    this.name = 'CameraEffectError';
  }
}

export function isCameraEffectMode(value: unknown): value is CameraEffectMode {
  return CAMERA_EFFECT_MODES.some((mode) => value === mode);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function inRange(value: unknown, setting: keyof typeof CAMERA_EFFECT_RANGES): value is number {
  return numberInRange(value, CAMERA_EFFECT_RANGES[setting].min, CAMERA_EFFECT_RANGES[setting].max);
}

/** A corrupt saved privacy choice must never be restored as an unprocessed camera. */
export function restoreCameraEffectSettings(value: unknown): CameraEffectSettings {
  if (!isRecord(value)
    || !isCameraEffectMode(value.mode)
    || !isHexColor(value.backgroundColor)
    || (value.backgroundSource !== 'color' && value.backgroundSource !== 'image')
    || !inRange(value.blurRadius, 'blurRadius')
    || !inRange(value.personThreshold, 'personThreshold')
    || !inRange(value.edgeSoftness, 'edgeSoftness')
    || !isHexColor(value.keyColor)
    || !inRange(value.keyTolerance, 'keyTolerance')
    || !inRange(value.keySoftness, 'keySoftness')
    || !inRange(value.spillReduction, 'spillReduction')
    || (Object.hasOwn(value, 'limitQuality')
      ? typeof value.limitQuality !== 'boolean'
      : !Object.hasOwn(value, 'limitFpsTo30') && !Object.hasOwn(value, 'maxFps'))
    || (Object.hasOwn(value, 'limitFpsTo30') && typeof value.limitFpsTo30 !== 'boolean')
    || (Object.hasOwn(value, 'maxFps') && !numberInRange(value.maxFps, 5, 24))
    || !optional(value, 'mirror', mirror => typeof mirror === 'boolean')
    || !optional(value, 'personFocus', focus => CAMERA_PERSON_FOCUS.some(option => option === focus))
    || !optional(value, 'backgroundZoom', zoom => inRange(zoom, 'backgroundZoom'))
    || !optional(value, 'backgroundPositionX', position => inRange(position, 'backgroundPositionX'))
    || !optional(value, 'backgroundPositionY', position => inRange(position, 'backgroundPositionY'))) {
    throw new CameraEffectError('settings');
  }
  const defaults = DEFAULT_CAMERA_EFFECT_SETTINGS;
  return {
    mode: value.mode,
    backgroundColor: value.backgroundColor.toLowerCase(),
    backgroundSource: value.backgroundSource,
    blurRadius: value.blurRadius,
    personThreshold: value.personThreshold,
    edgeSoftness: value.edgeSoftness,
    keyColor: value.keyColor.toLowerCase(),
    keyTolerance: value.keyTolerance,
    keySoftness: value.keySoftness,
    spillReduction: value.spillReduction,
    // Preserve the explicit legacy switch; older numeric caps stay removed.
    limitQuality: typeof value.limitQuality === 'boolean' ? value.limitQuality : value.limitFpsTo30 === true,
    // Choices added later are absent from older saves and start at their defaults.
    mirror: typeof value.mirror === 'boolean' ? value.mirror : defaults.mirror,
    personFocus: value.personFocus === 'main' ? 'main' : defaults.personFocus,
    backgroundZoom: typeof value.backgroundZoom === 'number' ? value.backgroundZoom : defaults.backgroundZoom,
    backgroundPositionX: typeof value.backgroundPositionX === 'number' ? value.backgroundPositionX : defaults.backgroundPositionX,
    backgroundPositionY: typeof value.backgroundPositionY === 'number' ? value.backgroundPositionY : defaults.backgroundPositionY,
  };
}

/** A missing field is accepted, but a present one must be valid. */
function optional(record: Record<string, unknown>, key: string, valid: (value: unknown) => boolean): boolean {
  return !Object.hasOwn(record, key) || valid(record[key]);
}

/** The camera needs the processor whenever its pixels differ from the raw capture. */
export function needsCameraProcessing(settings: CameraEffectSettings): boolean {
  return settings.mode !== 'off' || settings.mirror;
}

export const CAMERA_FRAMING_KEYS = Object.freeze(['backgroundZoom', 'backgroundPositionX', 'backgroundPositionY'] as const);
export type CameraBackgroundFraming = Pick<CameraEffectSettings, typeof CAMERA_FRAMING_KEYS[number]>;

/** Framing only places the chosen picture: it never decides which camera pixels are shown. */
export function isCameraFramingPatch(patch: Partial<CameraEffectSettings>): boolean {
  const keys = Object.keys(patch);
  return keys.length > 0 && keys.every(key => (CAMERA_FRAMING_KEYS as readonly string[]).includes(key));
}
export interface CameraImageRect { x: number; y: number; width: number; height: number }

/**
 * Places the background image like CSS `object-fit: cover` plus a zoom and an
 * `object-position`, so the editor preview and the transmitted frame always agree.
 */
export function backgroundImageRect(
  frameWidth: number,
  frameHeight: number,
  imageWidth: number,
  imageHeight: number,
  settings: CameraBackgroundFraming,
): CameraImageRect {
  if (![frameWidth, frameHeight, imageWidth, imageHeight].every(value => Number.isFinite(value) && value > 0)) {
    throw new CameraEffectError('processing');
  }
  const scale = Math.max(frameWidth / imageWidth, frameHeight / imageHeight) * settings.backgroundZoom / 100;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    x: (frameWidth - width) * settings.backgroundPositionX / 100,
    y: (frameHeight - height) * settings.backgroundPositionY / 100,
    width,
    height,
  };
}

/**
 * The position (0..100) that places the image at `offset` pixels from the frame edge,
 * the inverse of `backgroundImageRect` used while dragging. A fully covering image has
 * no slack along that axis, so its position stays centered.
 */
export function backgroundPositionForOffset(frameSize: number, imageSize: number, offset: number): number {
  const slack = frameSize - imageSize;
  if (slack > -0.5) return 50;
  return Math.max(0, Math.min(100, offset / slack * 100));
}

/**
 * The framing after dragging the image by `deltaX` and `deltaY` pixels of a frame of that size. An axis the
 * image already fills exactly has nothing to move and keeps its value.
 */
export function moveBackground(
  frameWidth: number,
  frameHeight: number,
  imageWidth: number,
  imageHeight: number,
  settings: CameraBackgroundFraming,
  deltaX: number,
  deltaY: number,
): CameraBackgroundFraming {
  const rect = backgroundImageRect(frameWidth, frameHeight, imageWidth, imageHeight, settings);
  const axis = (frameSize: number, imageSize: number, offset: number, position: number) =>
    imageSize - frameSize > 0.5 ? backgroundPositionForOffset(frameSize, imageSize, offset) : position;
  return {
    backgroundZoom: settings.backgroundZoom,
    backgroundPositionX: axis(frameWidth, rect.width, rect.x + deltaX, settings.backgroundPositionX),
    backgroundPositionY: axis(frameHeight, rect.height, rect.y + deltaY, settings.backgroundPositionY),
  };
}

/**
 * The framing after zooming to `zoom` around a point of the frame (in frame pixels): the
 * part of the image under that point stays under it, like zooming in an image editor.
 */
export function zoomBackgroundAt(
  frameWidth: number,
  frameHeight: number,
  imageWidth: number,
  imageHeight: number,
  settings: CameraBackgroundFraming,
  zoom: number,
  pointX: number,
  pointY: number,
): CameraBackgroundFraming {
  const before = backgroundImageRect(frameWidth, frameHeight, imageWidth, imageHeight, settings);
  const backgroundZoom = Math.max(CAMERA_BACKGROUND_ZOOM.min, Math.min(CAMERA_BACKGROUND_ZOOM.max, zoom));
  const ratio = backgroundZoom / settings.backgroundZoom;
  const axis = (frameSize: number, size: number, offset: number, point: number) =>
    backgroundPositionForOffset(frameSize, size * ratio, point - (point - offset) * ratio);
  return {
    backgroundZoom,
    backgroundPositionX: axis(frameWidth, before.width, before.x, pointX),
    backgroundPositionY: axis(frameHeight, before.height, before.y, pointY),
  };
}

export function cameraEffectFrameRate(profileFps: number, limitQuality: boolean): number {
  if (!Number.isFinite(profileFps) || profileFps <= 0) throw new CameraEffectError('settings');
  return limitQuality ? Math.min(profileFps, CAMERA_EFFECT_LIMITS.optionalFpsCap) : profileFps;
}

export function needsPersonSegmentation(mode: CameraEffectMode): boolean {
  return mode === 'blur' || mode === 'color' || mode === 'image';
}

export function needsBackgroundImage(settings: CameraEffectSettings): boolean {
  return settings.mode === 'image' || (settings.mode === 'chroma' && settings.backgroundSource === 'image');
}

export function fitCameraEffectSize(
  width: number,
  height: number,
  maxWidth: number = CAMERA_EFFECT_LIMITS.maxWidth,
  maxHeight: number = CAMERA_EFFECT_LIMITS.maxHeight,
): { width: number; height: number } {
  if (![width, height, maxWidth, maxHeight].every((value) => Number.isFinite(value) && value >= 1)) {
    throw new CameraEffectError('processing');
  }
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.floor(width * scale / 2) * 2),
    height: Math.max(1, Math.floor(height * scale / 2) * 2),
  };
}

/** Which groups of adjustments the chosen effect uses. */
export function cameraEffectPanels(settings: CameraEffectSettings): Record<'blur' | 'person' | 'chroma' | 'color' | 'image' | 'performance', boolean> {
  return {
    blur: settings.mode === 'blur',
    person: needsPersonSegmentation(settings.mode),
    chroma: settings.mode === 'chroma',
    color: settings.mode === 'color' || (settings.mode === 'chroma' && settings.backgroundSource === 'color'),
    image: needsBackgroundImage(settings),
    // The mirror alone also runs through the processor, so its limits apply too.
    performance: needsCameraProcessing(settings),
  };
}

/** A framing chosen for another picture means nothing for a new one. */
export function settingsForNewBackground(settings: CameraEffectSettings): CameraEffectSettings {
  const { backgroundZoom, backgroundPositionX, backgroundPositionY } = DEFAULT_CAMERA_EFFECT_SETTINGS;
  return { ...settings, backgroundZoom, backgroundPositionX, backgroundPositionY };
}

/** Without its picture an effect goes on with the chosen color, never with the real background. */
export function settingsWithoutBackground(settings: CameraEffectSettings): CameraEffectSettings {
  return { ...settings, mode: settings.mode === 'image' ? 'color' : settings.mode, backgroundSource: 'color' };
}
