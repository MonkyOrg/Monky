import { uploadAttachment as uploadToServer, type UploadHandle } from '@monky/client-core';
import { getActiveNetworkClient, type NetworkClient } from './NetworkClient';

/** Uploads one file to the connected host (#11), as every Monky client does (`@monky/client-core`). */
export function uploadAttachment(
  channelId: string,
  file: File,
  onProgress?: (fraction: number) => void,
  client: NetworkClient = getActiveNetworkClient(),
): UploadHandle {
  return uploadToServer(client, channelId, { body: file, name: file.name }, onProgress);
}