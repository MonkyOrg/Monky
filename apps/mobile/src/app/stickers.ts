import * as ImagePicker from 'expo-image-picker';
import { SaveFormat, manipulateAsync } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import { MAX_STICKERS_LISTED, MAX_STICKER_BYTES, fileNameExtension, isStickerFileName, sanitizeDownloadFileName, uniqueFileName } from '@monky/shared';
import { randomId } from '@monky/client-core';
import { t } from '../i18n';

/** A sticker kept on this phone. */
export interface PhoneSticker {
  /** The file's name, which is also what the sticker is searched by. */
  name: string;
  uri: string;
}

/** Why a picture can't be a sticker, in words for the person. */
export class StickerError extends Error {}

const DIRECTORY = new Directory(Paths.document, 'stickers');
/** A photo becomes a sticker at this size: it is drawn as a small square. */
const PHOTO_SIDE = 512;

export function listStickers(): PhoneSticker[] {
  if (!DIRECTORY.exists) return [];
  return DIRECTORY.list()
    .flatMap(file => file instanceof File && isStickerFileName(file.name) ? [{ name: file.name, uri: file.uri }] : [])
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_STICKERS_LISTED);
}

export function removeSticker(sticker: PhoneSticker): void {
  const file = new File(DIRECTORY, sticker.name);
  if (file.exists) file.delete();
}

/** Copies a picture into the collection, under a name no other sticker has. */
function keep(picture: File, wantedName: string): string {
  const name = sanitizeDownloadFileName(wantedName).replace(/^\.+/, '');
  if (!isStickerFileName(name)) throw new StickerError(t('chat.stickerSaveBadFormat'));
  if (!picture.size || picture.size > MAX_STICKER_BYTES) throw new StickerError(t('emojiPicker.stickerTooLarge', { name }));
  if (!DIRECTORY.exists) DIRECTORY.create({ intermediates: true });
  const free = uniqueFileName(name, candidate => new File(DIRECTORY, candidate).exists);
  // Not a move: that would point `picture` at the kept file, which the caller's cleanup would then delete.
  picture.copySync(new File(DIRECTORY, free));
  return free;
}

/** Keeps a sticker someone sent; answers with the name it got. */
export async function saveSticker(url: string, name: string): Promise<string> {
  const picture = await File.downloadFileAsync(url, new File(Paths.cache, `sticker-${randomId()}`), { idempotent: true });
  try {
    return keep(picture, name);
  } finally {
    if (picture.exists) picture.delete();
  }
}

/** Asks for pictures of the gallery and keeps them. False when the person gave up. */
export async function addStickers(): Promise<boolean> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) throw new StickerError(t('media.photosDenied'));
  // Full quality hands over the original file, which keeps an animation and a transparent background.
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1, allowsMultipleSelection: true });
  if (picked.canceled) return false;
  for (const asset of picked.assets) {
    const source = new File(asset.uri);
    const original = asset.fileName ?? source.name;
    const extension = fileNameExtension(original);
    let picture = source;
    let name = original;
    // A camera photo is far bigger than a sticker needs, and an iPhone's isn't in a format every device reads.
    if (/^\.jpe?g$/.test(extension) || !isStickerFileName(original)) {
      const longest = asset.width >= asset.height ? { width: PHOTO_SIDE } : { height: PHOTO_SIDE };
      const actions = Math.max(asset.width, asset.height) > PHOTO_SIDE ? [{ resize: longest }] : [];
      picture = new File((await manipulateAsync(asset.uri, actions, { format: SaveFormat.WEBP, compress: 0.9 })).uri);
      name = `${original.slice(0, original.length - extension.length) || 'sticker'}.webp`;
    }
    try {
      keep(picture, name);
    } finally {
      for (const copy of [source, picture]) if (copy.exists) copy.delete();
    }
  }
  return true;
}
