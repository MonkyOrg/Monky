import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat, type ImageResult } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import {
  CAMERA_EFFECT_ERROR_TEXTS, CAMERA_EFFECT_LIMITS, CameraEffectError, EventBus, needsBackgroundImage, needsCameraProcessing,
  settingsForNewBackground, settingsWithoutBackground, type CameraEffectErrorCode, type CameraEffectSettings,
} from '@monky/client-core';
import MonkyCamera, { CAMERA_EFFECTS } from '../../modules/monky-camera';
import { t } from '../i18n';
import { setVideoEffects } from '../platform/media';
import { keyValueStorage } from '../platform/storage';
import {
  backgroundName, patchCameraEffectChoices, restoreCameraEffectChoices, serializeCameraEffectChoices, type CameraEffectChoices,
} from './call/cameraEffectChoices';

const STORAGE_KEY = 'monky_camera_effects';
const DIRECTORY = new Directory(Paths.document, 'camera-background');

/** `choices` is null when what was saved cannot be read; no camera is shown then, until the person chooses "off". */
type CameraEffectsState = { choices: CameraEffectChoices; error: null } | { choices: null; error: CameraEffectError };

export const cameraEffectEvents = new EventBus<{ changed: void }>();

let state: CameraEffectsState | null = null;

/** The person's camera effects on this phone, as the desktop's camera settings keep them. */
export function cameraEffects(): CameraEffectsState {
  state ??= load();
  return state;
}

function load(): CameraEffectsState {
  try {
    return { choices: restoreCameraEffectChoices(keyValueStorage.getItem(STORAGE_KEY)), error: null };
  } catch (error) {
    return { choices: null, error: error instanceof CameraEffectError ? error : new CameraEffectError('storage', { cause: error }) };
  }
}

function save(choices: CameraEffectChoices): void {
  try {
    keyValueStorage.setItem(STORAGE_KEY, serializeCameraEffectChoices(choices));
  } catch (cause) {
    throw new CameraEffectError('storage', { cause });
  }
  state = { choices, error: null };
  cameraEffectEvents.emit('changed');
}

export function updateCameraEffects(patch: Partial<CameraEffectSettings>): void {
  save(patchCameraEffectChoices(cameraEffects().choices, patch));
}

/** The background picture's file, or null when none was chosen or it is gone. */
export function cameraBackgroundUri(): string | null {
  const background = cameraEffects().choices?.background;
  if (!background) return null;
  const file = new File(DIRECTORY, background.file);
  return file.exists ? file.uri : null;
}

function removeFile(name: string): void {
  const file = new File(DIRECTORY, name);
  if (file.exists) file.delete();
}

/**
 * A copy of the picture no bigger than the video needs, whichever way the phone is held. It is reduced while it is
 * read, so a photo straight from the camera does not have to fit in memory.
 */
async function shrink(uri: string): Promise<ImageResult> {
  const side = CAMERA_EFFECT_LIMITS.maxWidth;
  try {
    const picture = await ImageManipulator.manipulate(uri, { maxWidth: side, maxHeight: side }).renderAsync();
    try {
      return await picture.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
    } finally {
      picture.release();
    }
  } catch (cause) {
    throw new CameraEffectError('imageDecode', { cause });
  }
}

/**
 * Asks for a photo and makes it the background: a reduced copy the app keeps, so it goes on after the original is
 * deleted. The choice is saved first; the picture it replaces goes only then. False when the person gave up.
 */
export async function chooseCameraBackground(): Promise<boolean> {
  const unreadable = cameraEffects().error;
  if (unreadable) throw unreadable;
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) throw new Error(t('media.photosDenied'));
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return false;
  const source = new File(asset.uri);
  let copy: File | null = null;
  try {
    const picture = await shrink(asset.uri);
    copy = new File(picture.uri);
    const { choices, error } = cameraEffects();
    if (!choices) throw error;
    if (!DIRECTORY.exists) DIRECTORY.create({ intermediates: true });
    const file = `background-${Date.now()}.jpg`;
    copy.moveSync(new File(DIRECTORY, file), { overwrite: true });
    copy = null;
    try {
      save({
        settings: settingsForNewBackground(choices.settings),
        background: { file, name: backgroundName(asset.fileName, t('cameraEffects.replacementImage')), width: picture.width, height: picture.height },
      });
    } catch (failure) {
      removeFile(file);
      throw failure;
    }
    if (choices.background) removeFile(choices.background.file);
    return true;
  } finally {
    if (source.exists) source.delete();
    if (copy?.exists) copy.delete();
  }
}

/** Without its picture an effect goes on with the chosen color. */
export function removeCameraBackground(): void {
  const { choices } = cameraEffects();
  if (!choices?.background) return;
  save({ settings: settingsWithoutBackground(choices.settings), background: null });
  removeFile(choices.background.file);
}

/** Tracks whose frames already go through the effects: naming them again restarts the processor, with a black flash. */
const processed = new WeakSet<MediaStreamTrack>();

function nativeError(error: unknown): CameraEffectError {
  const code: unknown = typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;
  return new CameraEffectError(isErrorCode(code) ? code : 'processing', { cause: error });
}

function isErrorCode(code: unknown): code is CameraEffectErrorCode {
  return typeof code === 'string' && Object.hasOwn(CAMERA_EFFECT_ERROR_TEXTS, code);
}

/**
 * Puts the current choices on a camera, and on the ones it already films with. Choices made meanwhile are applied
 * too. It throws when they cannot be, and the camera must then stop: it never shows the room the person hid.
 */
export async function applyCameraEffects(track: MediaStreamTrack): Promise<void> {
  for (;;) {
    const current = cameraEffects();
    if (!current.choices) throw current.error;
    const { settings } = current.choices;
    if (needsCameraProcessing(settings)) {
      const image = needsBackgroundImage(settings) ? cameraBackgroundUri() : null;
      if (needsBackgroundImage(settings) && !image) throw new CameraEffectError('imageMissing');
      try {
        await MonkyCamera.setEffects(settings, image);
      } catch (error) {
        if (current === cameraEffects()) throw nativeError(error);
      }
      if (track.readyState !== 'live') return;
      if (current !== cameraEffects()) continue;
      if (!processed.has(track)) setVideoEffects(track, [CAMERA_EFFECTS]);
      processed.add(track);
    } else if (processed.delete(track)) {
      setVideoEffects(track, []);
    }
    return;
  }
}

/** Keeps an open camera on the choices made from now on, until the returned function is called. */
export function followCameraEffects(track: MediaStreamTrack, onFailure: (error: CameraEffectError) => void): () => void {
  let following = true;
  const fail = (error: unknown) => {
    if (following) onFailure(error instanceof CameraEffectError ? error : new CameraEffectError('processing', { cause: error }));
  };
  const changes = cameraEffectEvents.on('changed', () => { applyCameraEffects(track).catch(fail); });
  const failures = MonkyCamera.addListener('onFailure', ({ code }) => fail(new CameraEffectError(code)));
  return () => {
    following = false;
    changes();
    failures.remove();
  };
}
