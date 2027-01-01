import { CameraEffectError, DEFAULT_CAMERA_EFFECT_SETTINGS, restoreCameraEffectSettings, type CameraEffectSettings } from '@monky/client-core';
import { KEPT_FILE_NAME } from '../keptFileName.ts';

/** The picture that replaces the background, kept by the app under `file`. */
export interface CameraBackground {
  file: string;
  /** What the person knows it by. */
  name: string;
  width: number;
  height: number;
}

export interface CameraEffectChoices {
  settings: CameraEffectSettings;
  background: CameraBackground | null;
}

const VERSION = 1;
const MAX_NAME_LENGTH = 160;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isSize = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0;

export function backgroundName(name: string | null | undefined, fallback: string): string {
  return (name?.trim() || fallback).slice(0, MAX_NAME_LENGTH);
}

function readBackground(value: unknown): CameraBackground | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.file !== 'string' || !KEPT_FILE_NAME.test(value.file)
    || typeof value.name !== 'string' || value.name.length > MAX_NAME_LENGTH || !isSize(value.width) || !isSize(value.height)) {
    throw new CameraEffectError('settings');
  }
  return { file: value.file, name: value.name, width: value.width, height: value.height };
}

/**
 * The saved choices, or the defaults when none were ever made. Text that no longer reads throws instead of falling
 * back to them: "off" would show the room behind the person after they chose to hide it.
 */
export function restoreCameraEffectChoices(text: string | null): CameraEffectChoices {
  if (text === null) return { settings: { ...DEFAULT_CAMERA_EFFECT_SETTINGS }, background: null };
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch (cause) {
    throw new CameraEffectError('settings', { cause });
  }
  if (!isRecord(saved) || saved.version !== VERSION) throw new CameraEffectError('settings');
  return { settings: restoreCameraEffectSettings(saved.settings), background: readBackground(saved.background) };
}

export function serializeCameraEffectChoices({ settings, background }: CameraEffectChoices): string {
  return JSON.stringify({ version: VERSION, settings, background });
}

/** The choices after a change. Unreadable ones (`null`) only give way to an explicit "off", which starts them over. */
export function patchCameraEffectChoices(choices: CameraEffectChoices | null, patch: Partial<CameraEffectSettings>): CameraEffectChoices {
  if (!choices && patch.mode !== 'off') throw new CameraEffectError('settings');
  const { settings, background } = choices ?? restoreCameraEffectChoices(null);
  return { settings: restoreCameraEffectSettings({ ...settings, ...patch }), background };
}
