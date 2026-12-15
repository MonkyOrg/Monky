import * as ImagePicker from 'expo-image-picker';
import { MessageType, communityImageUploadResultSchema } from '@monky/shared';
import { resolveImageUrl } from '@monky/client-core';
import { t } from '../i18n';
import { reportError } from '../components/feedback';
import type { MobileSession } from './monky';

/** Images staged on a server for polls, events and bot forms: their reference, and what the form shows for it. */
export interface StagedImage {
  ref: string;
  preview: string;
}

/** What each staged reference looks like, for forms that keep only the reference. */
const previews = new Map<string, string>();

export function stagedImagePreview(ref: string): string | undefined {
  return previews.get(ref);
}

/** A photo picked from the gallery, as a data URL the server stages; null when the person gave up or was refused. */
export async function pickImageData(): Promise<string | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    reportError(null, t('media.photosDenied'));
    return null;
  }
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, base64: true, quality: 0.85 });
  const asset = picked.canceled ? undefined : picked.assets[0];
  return asset?.base64 ? `data:${asset.mimeType ?? 'image/jpeg'};base64,${asset.base64}` : null;
}

/** Stages one picked image for a channel, as the desktop's image fields do; null when nothing was picked. */
export async function stageCommunityImage(session: MobileSession, channelId: string): Promise<StagedImage | null> {
  const imageData = await pickImageData();
  if (!imageData) return null;
  const { client } = session;
  const response = communityImageUploadResultSchema.parse(
    await client.sendRequest<unknown>(MessageType.COMMUNITY_IMAGE_UPLOAD, { channelId, imageData }));
  const preview = resolveImageUrl(response.url, client.getHttpBaseUrl()) ?? '';
  previews.set(response.ref, preview);
  return { ref: response.ref, preview };
}
