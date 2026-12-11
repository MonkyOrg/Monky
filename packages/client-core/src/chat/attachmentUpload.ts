import { MessageType, type AttachmentMeta, type ChatUploadTokenPayload } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { coreText } from '../i18n/text';

export interface UploadHandle {
  /** Resolves with the finalized attachment metadata once stored on the host. */
  promise: Promise<AttachmentMeta>;
  /** Aborts an in-flight upload (best effort). */
  cancel: () => void;
}

/**
 * Uploads one file to the server the client is connected to (#11):
 *   1. request a short-lived upload token over the WebSocket
 *   2. stream the bytes to POST /attachments?token=...&name=...
 *   3. resolve with the AttachmentMeta returned by the host
 *
 * The token is bound to {userId, channelId} and consumed once, so one token is
 * requested per file. Progress (0..1) is reported through `onProgress`.
 */
export function uploadAttachment(
  client: ProtocolClient,
  channelId: string,
  file: { body: Blob; name: string },
  onProgress?: (fraction: number) => void,
): UploadHandle {
  let xhr: XMLHttpRequest | null = null;
  let cancelled = false;

  const promise = (async (): Promise<AttachmentMeta> => {
    const token = await requestUploadToken(client, channelId);
    if (cancelled) throw new Error(coreText('upload.cancelled'));

    const base = client.getHttpBaseUrl();
    if (!base) throw new Error(coreText('upload.noConnection'));

    const url = `${base}/attachments?token=${encodeURIComponent(token)}&name=${encodeURIComponent(file.name)}`;

    return await new Promise<AttachmentMeta>((resolve, reject) => {
      const request = new XMLHttpRequest();
      xhr = request;
      request.open('POST', url);
      request.responseType = 'json';
      // Server ignores the declared type (classifies by magic bytes); octet-stream
      // keeps the request simple and predictable across platforms.
      request.setRequestHeader('Content-Type', 'application/octet-stream');

      const cleanupListeners = () => {
        request.upload.onprogress = null;
        request.onload = null;
        request.onerror = null;
        request.onabort = null;
      };

      request.upload.onprogress = (e) => {
        if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total);
      };

      request.onload = () => {
        const body: unknown = request.response;
        const status = request.status;
        cleanupListeners();
        if (status === 200 && isAttachmentMeta(body)) {
          onProgress?.(1);
          resolve(body);
        } else {
          reject(new Error(mapUploadError(status, body)));
        }
      };
      request.onerror = () => {
        cleanupListeners();
        reject(new Error(coreText('upload.networkFailed')));
      };
      request.onabort = () => {
        cleanupListeners();
        reject(new Error(coreText('upload.cancelled')));
      };

      request.send(file.body);
    });
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
      try {
        xhr?.abort();
      } catch {
        /* ignore */
      }
      xhr = null;
    },
  };
}

function isAttachmentMeta(body: unknown): body is AttachmentMeta {
  return typeof body === 'object' && body !== null && 'id' in body && typeof body.id === 'string' && body.id !== '';
}

async function requestUploadToken(client: ProtocolClient, channelId: string): Promise<string> {
  const reply = await client.sendRequest<ChatUploadTokenPayload>(MessageType.CHAT_REQUEST_UPLOAD_TOKEN, { channelId });
  if (!reply?.token) throw new Error(coreText('upload.tokenFailed'));
  return reply.token;
}

function mapUploadError(status: number, body: unknown): string {
  if (typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string' && body.message) {
    return body.message;
  }
  switch (status) {
    case 413:
      return coreText('upload.tooLarge');
    case 507:
      return coreText('upload.storageFull');
    case 401:
      return coreText('upload.tokenExpired');
    default:
      return coreText('upload.failed');
  }
}
