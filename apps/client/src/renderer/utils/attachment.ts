import { resolveAttachmentUrl } from '@monky/client-core';
import { networkClient } from '../core/NetworkClient';

export { fileIconName, formatBytes, isAudioFile, resolveAttachmentUrl } from '@monky/client-core';

/** Attachment address on the server on screen; see `resolveAttachmentUrl`. */
export function getAttachmentUrl(url?: string | null): string {
  return resolveAttachmentUrl(url, networkClient.getHttpBaseUrl());
}
