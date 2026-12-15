import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { LIMITS, SERVER_SOUND_EXTENSIONS, serverSoundMimeTypeOf, type AppSoundKey } from '@monky/shared';
import { t } from '../i18n';
import { preferences, updatePreferences } from './preferences';

const DIRECTORY = new Directory(Paths.document, 'custom-sounds');
/** A cue is short: a file this big is never one, and the whole file is read to check what it is. */
export const CUSTOM_SOUND_MAX_BYTES = LIMITS.MAX_SOUNDBOARD_FILE_SIZE;

/** The person's own sound for `key`, ready to play, or null when a server's or the app's plays. */
export function customSoundUri(key: AppSoundKey): string | null {
  const name = preferences().customSounds[key];
  if (!name) return null;
  const file = new File(DIRECTORY, name);
  return file.exists ? file.uri : null;
}

/** A file that cannot be a cue sound; its message says what one can be. */
export class CustomSoundError extends Error {}

function invalid(): CustomSoundError {
  return new CustomSoundError(t('sounds.customInvalid', { size: Math.round(CUSTOM_SOUND_MAX_BYTES / 1024 / 1024) }));
}

function removeFile(name: string): void {
  const file = new File(DIRECTORY, name);
  if (file.exists) file.delete();
}

/** Saves the choice first; the file it replaces goes only once the new one is in place. */
function keep(key: AppSoundKey, name: string | null): void {
  const previous = preferences().customSounds[key];
  const next = { ...preferences().customSounds };
  if (name) next[key] = name;
  else delete next[key];
  updatePreferences({ customSounds: next });
  if (previous && previous !== name) removeFile(previous);
}

/**
 * Asks for an audio file and makes it this person's sound for `key`, as the
 * desktop's "Trocar": a WAV, MP3, OGG or WebM, told by its bytes whatever it
 * is called, of at most 3 MB. The file is copied into the app, so it plays
 * even after the original is gone. False when the person gave up.
 */
export async function chooseCustomSound(key: AppSoundKey): Promise<boolean> {
  const picked = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return false;
  const source = new File(asset.uri);
  try {
    if ((asset.size ?? 0) > CUSTOM_SOUND_MAX_BYTES) throw invalid();
    const bytes = await source.bytes();
    const mimeType = bytes.length <= CUSTOM_SOUND_MAX_BYTES ? serverSoundMimeTypeOf(bytes) : null;
    if (!mimeType) throw invalid();
    if (!DIRECTORY.exists) DIRECTORY.create({ intermediates: true });
    const name = `${key}-${Date.now()}.${SERVER_SOUND_EXTENSIONS[mimeType]}`;
    const temporary = new File(DIRECTORY, `${name}.tmp`);
    temporary.writeSync(bytes);
    temporary.moveSync(new File(DIRECTORY, name), { overwrite: true });
    try {
      keep(key, name);
    } catch (error) {
      removeFile(name);
      throw error;
    }
    return true;
  } finally {
    // The picker's copy: what plays now is the app's own.
    if (source.exists) source.delete();
  }
}

export function resetCustomSound(key: AppSoundKey): void {
  keep(key, null);
}

export function resetAllCustomSounds(): void {
  const previous = Object.values(preferences().customSounds);
  updatePreferences({ customSounds: {} });
  for (const name of previous) if (name) removeFile(name);
}
