import { MessageType } from '@monky/shared';
import { ProfileSync } from '@monky/client-core';
import { sessionManager } from './SessionManager';
import { clientLog } from './ClientLogService';
import { connectionStore } from '../stores/connectionStore';
import { dmStore } from '../stores/dmStore';
import { getAvatarUrl, resolveImageUrl } from '../utils/avatar';
import { accountStorage } from '../utils/accountStorage';

/**
 * Nickname and avatar travel with the identity (#743 follow-up); the exchange is the core's
 * `ProfileSync`. This module gives it the desktop's own copy (account storage) and pictures.
 */

const THUMBNAIL_SIZES = [256, 192, 128, 96];
const THUMBNAIL_QUALITIES = [0.8, 0.65, 0.5];
/** Data URL length the avatar thumbnail aims for. */
const THUMBNAIL_TARGET_LENGTH = 60_000;

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Avatar could not be decoded'));
    image.src = source;
  });
}

/** The cropped avatar is a 512px PNG; DMs carry a small WebP of it, as small as fits the target. */
async function encodeThumbnail(source: string): Promise<string | null> {
  const image = await loadImage(source);
  let smallest: string | null = null;
  for (const size of THUMBNAIL_SIZES) {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, size / Math.max(image.naturalWidth || size, image.naturalHeight || size));
    canvas.width = Math.max(1, Math.round((image.naturalWidth || size) * scale));
    canvas.height = Math.max(1, Math.round((image.naturalHeight || size) * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of THUMBNAIL_QUALITIES) {
      const encoded = canvas.toDataURL('image/webp', quality);
      if (!encoded.startsWith('data:image/webp')) return null;
      if (encoded.length <= THUMBNAIL_TARGET_LENGTH) return encoded;
      if (!smallest || encoded.length < smallest.length) smallest = encoded;
    }
  }
  return smallest;
}

/** Own avatar for local rendering, even when this device never saved one. */
export function ownAvatarSource(): string | null {
  if (connectionStore.savedAvatarBase64) return connectionStore.savedAvatarBase64;
  for (const session of sessionManager.getAll()) {
    const avatar = resolveImageUrl(session.serverStore.currentUser?.avatarUrl, session.client.getHttpBaseUrl());
    if (avatar) return avatar;
  }
  return null;
}

/** Writes a nickname/avatar to this device and to every server it is on. */
export function applyProfileEverywhere(change: { nickname?: string; avatar?: string | null }): void {
  const { nickname, avatar } = change;
  for (const session of sessionManager.getAll()) {
    const user = session.serverStore.currentUser;
    if (user) {
      session.serverStore.updateCurrentUser({
        ...user,
        ...(nickname !== undefined ? { nickname } : {}),
        ...(avatar ? { avatarUrl: avatar } : {}),
      });
    }
    if (session.client.getStatus() !== 'CONNECTED') continue;
    if (nickname !== undefined) session.client.send(MessageType.USER_CHANGE_NICKNAME, { newNickname: nickname });
    if (avatar) session.client.send(MessageType.USER_UPDATE_AVATAR, { avatarBase64: avatar });
  }
  connectionStore.saveUserProfile(nickname ?? connectionStore.savedNickname, avatar);
  if (nickname !== undefined) {
    const footerName = document.getElementById('main-user-name');
    if (footerName) footerName.textContent = nickname;
  }
  if (avatar !== undefined) {
    const footerAvatar = document.getElementById('main-user-avatar') as HTMLImageElement | null;
    if (footerAvatar) footerAvatar.src = getAvatarUrl(avatar ?? ownAvatarSource());
  }
  dmStore.bus.emit('changed');
}

const profileSync = new ProfileSync({
  storage: accountStorage,
  local: () => ({ nickname: connectionStore.savedNickname, avatar: connectionStore.savedAvatarBase64 }),
  encodeThumbnail,
  apply: applyProfileEverywhere,
  dms: () => dmStore,
  log: clientLog,
});

export function clearProfileStamps(): void {
  profileSync.clear();
}

/** Marks the local nickname/avatar as chosen now, before DMs are running. */
export function stampProfileChange(fields: { nickname?: boolean; avatar?: boolean }, at = Date.now()): void {
  profileSync.stamp(fields, at);
}

/** The cropped avatar is a 512px PNG; DMs carry a small WebP of it instead. */
export function makeProfileThumbnail(source: string): Promise<string | null> {
  return profileSync.thumbnail(source);
}

/** Records an explicit nickname/avatar change and shares it with own devices and friends. */
export function recordProfileChange(fields: { nickname?: boolean; avatar?: boolean }): Promise<void> {
  return profileSync.record(fields);
}

/** Starts the profile exchange; call once DMs are running. */
export function initProfileSync(): Promise<() => void> {
  return profileSync.start();
}
