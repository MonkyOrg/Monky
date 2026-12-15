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

/** Text made on the phone (a form's results as CSV), written to the cache and handed to the share sheet. */
export async function shareTextFile(text: string, name: string, mime: string): Promise<void> {
  const folder = new Directory(Paths.cache, 'shared', randomId());
  folder.create({ intermediates: true, idempotent: true });
  const file = new File(folder, name);
  file.create();
  file.write(text);
  await Sharing.shareAsync(file.uri, { mimeType: mime, dialogTitle: name });
}