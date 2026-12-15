import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import {
  LIMITS, RECENT_SOUND_EXTENSIONS, SOUND_AUDIO_MIME_TYPES, fileNameExtension, isSoundboardAudioExtension, soundDownloadFileNameSchema,
  type RecentSoundMimeType, type SoundboardAudioExtension,
} from '@monky/shared';
import { EventBus } from '@monky/client-core';
import { t } from '../../i18n';
import { preferences, updatePreferences } from '../preferences';

/**
 * This phone's soundboard sounds: files the person added, kept among the app's documents, as
 * the web version keeps them in the browser when it cannot open a folder.
 */
const DIRECTORY = new Directory(Paths.document, 'soundboard');

export interface PhoneSound {
  /** The name shown: the file name without its extension. */
  name: string;
  fileName: string;
  uri: string;
  sizeBytes: number;
  ext: SoundboardAudioExtension;
}

export const libraryEvents = new EventBus<{ changed: void }>();

const isSoundName = (name: string) => soundDownloadFileNameSchema.safeParse(name).success;

function soundOf(file: File): PhoneSound | null {
  const ext = fileNameExtension(file.name);
  if (!isSoundboardAudioExtension(ext) || !isSoundName(file.name)) return null;
  return { name: file.name.slice(0, -ext.length), fileName: file.name, uri: file.uri, sizeBytes: file.size ?? 0, ext };
}

export function listSounds(): PhoneSound[] {
  if (!DIRECTORY.exists) return [];
  return DIRECTORY.list().flatMap(entry => {
    const sound = entry instanceof File ? soundOf(entry) : null;
    return sound ? [sound] : [];
  });
}

function ensureDirectory(): void {
  if (!DIRECTORY.exists) DIRECTORY.create({ intermediates: true });
}

/** A free name for `fileName`: itself, or "name (1).ext" onwards when it is taken. */
function freeFile(fileName: string): File | null {
  const ext = fileNameExtension(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  for (let attempt = 0; attempt < 100; attempt++) {
    const file = new File(DIRECTORY, attempt === 0 ? fileName : `${base} (${attempt})${ext}`);
    if (!file.exists && isSoundName(file.name)) return file;
  }
  return null;
}

/**
 * Adds the audio files the person picks. A file the soundboard cannot hold (another format, a
 * name a file cannot have, more than 3 MB) is left out and counted, so the person is told.
 */
export async function addSounds(): Promise<{ added: number; skipped: number } | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: true });
  if (picked.canceled) return null;
  ensureDirectory();
  let added = 0;
  let skipped = 0;
  for (const asset of picked.assets) {
    const source = new File(asset.uri);
    const ext = fileNameExtension(asset.name);
    const target = isSoundboardAudioExtension(ext) && (asset.size ?? source.size ?? 0) <= LIMITS.MAX_SOUNDBOARD_FILE_SIZE
      ? freeFile(asset.name) : null;
    if (!target) {
      // The picker's copy of a file left out.
      if (source.exists) source.delete();
      skipped++;
      continue;
    }
    // Moving the picker's copy: the File then names the sound in its new place.
    source.moveSync(target);
    added++;
  }
  if (added) libraryEvents.emit('changed');
  return { added, skipped };
}

/** Why a new name cannot be a sound's, or undefined when it can. */
export function renameProblem(sound: PhoneSound, name: string): string | undefined {
  const fileName = `${name}${sound.ext}`;
  if (!isSoundName(fileName)) return t('soundboard.fileError.invalid_request');
  if (fileName !== sound.fileName && new File(DIRECTORY, fileName).exists) return t('soundboard.fileError.exists');
  return undefined;
}

/** Gives a sound another name, keeping its extension; its favorite follows it. */
export function renameSound(sound: PhoneSound, name: string): void {
  const problem = renameProblem(sound, name);
  if (problem) throw new Error(problem);
  const fileName = `${name}${sound.ext}`;
  if (fileName === sound.fileName) return;
  const file = new File(DIRECTORY, sound.fileName);
  if (!file.exists) throw new Error(t('soundboard.fileError.missing'));
  file.moveSync(new File(DIRECTORY, fileName));
  const favorites = preferences().soundboardFavorites;
  if (favorites.includes(sound.fileName)) {
    updatePreferences({ soundboardFavorites: favorites.map(favorite => favorite === sound.fileName ? fileName : favorite) });
  }
  libraryEvents.emit('changed');
}

export function deleteSound(sound: PhoneSound): void {
  const file = new File(DIRECTORY, sound.fileName);
  if (file.exists) file.delete();
  const favorites = preferences().soundboardFavorites;
  if (favorites.includes(sound.fileName)) updatePreferences({ soundboardFavorites: favorites.filter(favorite => favorite !== sound.fileName) });
  libraryEvents.emit('changed');
}

export function isFavorite(sound: PhoneSound): boolean {
  return preferences().soundboardFavorites.includes(sound.fileName);
}

export function toggleFavorite(sound: PhoneSound): void {
  const favorites = preferences().soundboardFavorites;
  updatePreferences({
    soundboardFavorites: favorites.includes(sound.fileName) ? favorites.filter(name => name !== sound.fileName) : [...favorites, sound.fileName],
  });
}

/** A sound as a call receives it: its name, its type and its bytes in base64. Null when it cannot be sent. */
export async function readSound(sound: PhoneSound): Promise<{ soundName: string; mimeType: string; base64: string } | null> {
  const file = new File(DIRECTORY, sound.fileName);
  if (!file.exists || (file.size ?? 0) > LIMITS.MAX_SOUNDBOARD_FILE_SIZE) return null;
  return { soundName: sound.name, mimeType: SOUND_AUDIO_MIME_TYPES[sound.ext][0], base64: await file.base64() };
}

/** A name a file can have, from a sound's name someone else chose. */
function fileBaseName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/gu, '_').trim().replace(/^\.+|[. ]+$/gu, '');
  return cleaned.slice(0, 100) || 'audio';
}

/** Keeps a sound heard on a server among this phone's sounds; the name it got. */
export function saveSound(soundName: string, mimeType: RecentSoundMimeType, base64: string): string {
  ensureDirectory();
  const ext = `.${RECENT_SOUND_EXTENSIONS[mimeType]}`;
  const target = freeFile(`${fileBaseName(soundName)}${ext}`) ?? freeFile(`audio${ext}`);
  if (!target) throw new Error(t('soundboard.fileError.exists'));
  const temporary = new File(DIRECTORY, `${target.name}.tmp`);
  temporary.writeSync(base64, { encoding: 'base64' });
  temporary.moveSync(target);
  libraryEvents.emit('changed');
  return target.name.slice(0, -ext.length);
}
