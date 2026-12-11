import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { randomId } from '@monky/client-core';

/**
 * A file from a server (or already on the phone), downloaded and handed to the system share sheet: there the person saves it
 * (Files, Downloads, Photos), opens it in another app or sends it on. The copy lives in the cache.
 */
export async function shareRemoteFile(url: string, name: string, mime?: string): Promise<void> {
  // A file already on the phone (a decrypted DM file) goes to the share sheet as it is.
  if (url.startsWith('file:')) {
    await Sharing.shareAsync(url, { mimeType: mime || 'application/octet-stream', dialogTitle: name });
    return;
  }
  const folder = new Directory(Paths.cache, 'shared', randomId());
  folder.create({ intermediates: true, idempotent: true });
  const file = await File.downloadFileAsync(url, new File(folder, name || 'file'), { idempotent: true });
  await Sharing.shareAsync(file.uri, { mimeType: mime || 'application/octet-stream', dialogTitle: name });
}
