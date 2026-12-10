/**
 * The Accessibility settings: how big the interface is, how much it moves,
 * its contrast, animated images, cues that do not rely on color alone and
 * what a screen reader is told. Saved with the other settings and restored
 * value by value, so a damaged or older save falls back to the defaults.
 */

/** Interface sizes offered, in percent of the normal size. */
export const UI_SCALES = [80, 90, 100, 110, 125, 150, 175, 200] as const;
export type UiScale = typeof UI_SCALES[number];

export const MOTION_PREFERENCES = ['system', 'reduce'] as const;
export type MotionPreference = typeof MOTION_PREFERENCES[number];

export const CONTRAST_PREFERENCES = ['standard', 'high'] as const;
export type ContrastPreference = typeof CONTRAST_PREFERENCES[number];

/** `hover`: GIFs, animated avatars and stickers stay still until pointed at or focused. */
export const ANIMATED_IMAGE_PREFERENCES = ['play', 'hover'] as const;
export type AnimatedImagePreference = typeof ANIMATED_IMAGE_PREFERENCES[number];

export interface AccessibilityPreferences {
  uiScale: UiScale;
  motion: MotionPreference;
  contrast: ContrastPreference;
  animatedImages: AnimatedImagePreference;
  /** Links underlined, not told apart from text by their color only. */
  underlineLinks: boolean;
  /** Each status dot also gets its own shape (idle, busy, offline). */
  statusShapes: boolean;
  /** Screen readers read new messages of the conversation on screen, and mentions elsewhere. */
  announceMessages: boolean;
  /** Screen readers hear who joins and leaves the call, and who starts sharing a screen. */
  announceCalls: boolean;
}

export const DEFAULT_ACCESSIBILITY: Readonly<AccessibilityPreferences> = Object.freeze({
  uiScale: 100,
  motion: 'system',
  contrast: 'standard',
  animatedImages: 'play',
  underlineLinks: false,
  statusShapes: false,
  announceMessages: true,
  announceCalls: true,
});

function oneOf<T extends string | number>(options: readonly T[], value: unknown, fallback: T): T {
  return options.includes(value as T) ? value as T : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function restoreAccessibility(value: unknown): AccessibilityPreferences {
  const saved: Partial<Record<keyof AccessibilityPreferences, unknown>> =
    value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const defaults = DEFAULT_ACCESSIBILITY;
  return {
    uiScale: oneOf(UI_SCALES, saved.uiScale, defaults.uiScale),
    motion: oneOf(MOTION_PREFERENCES, saved.motion, defaults.motion),
    contrast: oneOf(CONTRAST_PREFERENCES, saved.contrast, defaults.contrast),
    animatedImages: oneOf(ANIMATED_IMAGE_PREFERENCES, saved.animatedImages, defaults.animatedImages),
    underlineLinks: flag(saved.underlineLinks, defaults.underlineLinks),
    statusShapes: flag(saved.statusShapes, defaults.statusShapes),
    announceMessages: flag(saved.announceMessages, defaults.announceMessages),
    announceCalls: flag(saved.announceCalls, defaults.announceCalls),
  };
}

/** The size one step bigger (1) or smaller (-1) than `current`, or the normal size (0). */
export function steppedUiScale(current: UiScale, step: -1 | 0 | 1): UiScale {
  if (step === 0) return 100;
  const index = UI_SCALES.indexOf(current);
  return UI_SCALES[Math.max(0, Math.min(UI_SCALES.length - 1, index + step))];
}
