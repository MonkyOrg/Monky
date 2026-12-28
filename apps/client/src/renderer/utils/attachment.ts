import { AttachmentKind } from '@monky/shared';
import { resolveAttachmentUrl } from '@monky/client-core';
import { networkClient } from '../core/NetworkClient';

export { formatBytes, resolveAttachmentUrl } from '@monky/client-core';

/** Attachment address on the server on screen; see `resolveAttachmentUrl`. */
export function getAttachmentUrl(url?: string | null): string {
  return resolveAttachmentUrl(url, networkClient.getHttpBaseUrl());
}

/** Material Symbols icon name for a non-previewable attachment chip. */
export function fileIconName(kind: AttachmentKind, mimeType: string, name: string): string {
  if (kind === 'image') return 'image';
  if (kind === 'video') return 'movie';
  const lower = (name || '').toLowerCase();
  if (mimeType.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a|aac)$/.test(lower)) return 'audio_file';
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) return 'picture_as_pdf';
  if (/\.(zip|rar|7z|tar|gz|bz2)$/.test(lower)) return 'folder_zip';
  if (/\.(doc|docx|odt|rtf)$/.test(lower)) return 'description';
  if (/\.(xls|xlsx|ods|csv)$/.test(lower)) return 'table_chart';
  if (/\.(ppt|pptx|odp)$/.test(lower)) return 'slideshow';
  if (/\.(js|ts|tsx|jsx|py|java|c|cpp|cs|go|rs|rb|php|html|css|json|xml|sh)$/.test(lower)) return 'code';
  return 'draft';
}
