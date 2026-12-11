import { SaveFormat, manipulateAsync } from 'expo-image-manipulator';
import { MessageType, type CustomStatus } from '@monky/shared';
import {
  PROFILE_THUMBNAIL_TARGET_LENGTH, ProfileSync, choosePresence, saveCustomStatus, type PresenceStatus, type PresenceTarget,
  type ProfileChange,
} from '@monky/client-core';
import { keyValueStorage } from '../platform/storage';
import { directMessages } from './directMessages';
import { mobileLog } from '../platform/log';
import { monky } from './monky';
import { keepOwnAvatar, keepOwnPresence, ownAvatar, ownPresence } from './ownProfile';

/** Size of the picture the servers keep, as the desktop crops it. */
const AVATAR_SIZE = 512;
const THUMBNAIL_SIZES = [256, 192, 128, 96];
const THUMBNAIL_QUALITIES = [0.8, 0.65, 0.5];

/** A picked photo as the square 512 px PNG every server keeps. */
export async function avatarFromPhoto(uri: string): Promise<string> {
  const result = await manipulateAsync(uri, [{ resize: { width: AVATAR_SIZE, height: AVATAR_SIZE } }], { format: SaveFormat.PNG, base64: true });
  if (!result.base64) throw new Error('No picture');
  return `data:image/png;base64,${result.base64}`;
}

/** The small WebP DMs carry, the smallest that fits the target, as the desktop encodes it. */
async function encodeThumbnail(source: string): Promise<string | null> {
  let smallest: string | null = null;
  for (const size of THUMBNAIL_SIZES) {
    for (const compress of THUMBNAIL_QUALITIES) {
      const result = await manipulateAsync(source, [{ resize: { width: size, height: size } }], { format: SaveFormat.WEBP, compress, base64: true });
      if (!result.base64) return null;
      const encoded = `data:image/webp;base64,${result.base64}`;
      if (encoded.length <= PROFILE_THUMBNAIL_TARGET_LENGTH) return encoded;
      if (!smallest || encoded.length < smallest.length) smallest = encoded;
    }
  }
  return smallest;
}

/** Writes a nickname/avatar to this phone and to every server it is on. */
function applyEverywhere(change: ProfileChange): void {
  const { nickname, avatar } = change;
  for (const session of monky.allSessions()) {
    const { server } = session.stores;
    const user = server.currentUser;
    if (user) server.updateCurrentUser({ ...user, ...(nickname !== undefined ? { nickname } : {}), ...(avatar !== undefined ? { avatarUrl: avatar } : {}) });
    if (session.client.getStatus() !== 'CONNECTED') continue;
    if (nickname !== undefined) session.client.send(MessageType.USER_CHANGE_NICKNAME, { newNickname: nickname });
    if (avatar !== undefined) session.client.send(MessageType.USER_UPDATE_AVATAR, { avatarBase64: avatar, mimeType: 'image/png' });
  }
  if (nickname !== undefined) monky.renameEverywhere(nickname);
  if (avatar !== undefined) keepOwnAvatar(avatar);
  directMessages()?.bus.emit('changed');
}

/** Nickname and picture travel with the identity, to this person's other devices and to friends (core `ProfileSync`). */
export const profileSync = new ProfileSync({
  storage: keyValueStorage,
  local: () => ({ nickname: monky.nickname, avatar: ownAvatar() }),
  encodeThumbnail,
  apply: applyEverywhere,
  dms: () => directMessages(),
  log: mobileLog,
});

export async function changeAvatar(avatar: string | null): Promise<void> {
  applyEverywhere({ avatar });
  await profileSync.record({ avatar: true });
}

export async function changeNickname(nickname: string): Promise<void> {
  applyEverywhere({ nickname });
  await profileSync.record({ nickname: true });
}

function presenceTargets(): PresenceTarget[] {
  return monky.allSessions().map(session => ({ client: session.client, server: session.stores.server }));
}

export function choosePresenceStatus(status: PresenceStatus): void {
  const next = choosePresence(ownPresence(), status, presenceTargets());
  if (next) keepOwnPresence(next);
}

export function saveOwnCustomStatus(customStatus: CustomStatus | null): void {
  keepOwnPresence(saveCustomStatus(ownPresence(), customStatus, presenceTargets()));
}
