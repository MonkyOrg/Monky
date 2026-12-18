import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { maxAttachmentBytes, sendItemsToChannel, type ForwardItem } from '@monky/client-core';
import type { ClientLogOwner } from '@monky/shared';
import { t } from '../i18n';
import { appLogs } from '../platform/log';
import { monky, type MobileSession } from './monky';

/** Whose logs these are: the header names the nickname and the end of the public key. */
function owner(): ClientLogOwner {
  return { nickname: monky.nickname, publicKey: monky.identity.kind === 'ready' ? monky.identity.identity.publicKey : '' };
}

/** The logs as a text file in the cache, at most `maxBytes`: what gets uploaded or shared. */
function writeLogsFile(maxBytes: number): { file: File; truncated: boolean } {
  const bundle = appLogs.bundle(maxBytes, owner());
  if (!bundle.success) throw new Error(t(bundle.error === 'no-logs' ? 'settings.logsEmpty' : 'settings.logsSendFailed'));
  // A shared file may still be read by the app it went to, so earlier exports go only when the next one is made.
  for (const entry of Paths.cache.list()) if (entry instanceof File && entry.name.startsWith('monky-logs-')) entry.delete();
  const file = new File(Paths.cache, bundle.fileName);
  file.create();
  file.writeSync(bundle.content);
  return { file, truncated: bundle.truncated };
}

export function serverName(session: MobileSession): string {
  return session.stores.server.serverDetails?.name ?? session.address.host;
}

/**
 * Posts the logs to a text channel as a file, as the desktop does: only the
 * newest that fit the server's file limit go, and the message says when older
 * entries were left out.
 */
export async function sendLogsToChannel(session: MobileSession, channelId: string): Promise<void> {
  const { file, truncated } = writeLogsFile(maxAttachmentBytes(session.stores.server));
  try {
    const body = await (await fetch(file.uri)).blob();
    const item: ForwardItem = {
      content: truncated ? t('settings.logsSendTruncated') : '',
      attachments: [{ name: file.name, mime: 'text/plain', size: body.size, load: async () => body }],
      sourceLabel: null,
      createdAt: Date.now(),
    };
    const result = await sendItemsToChannel([item], channelId,
      { client: session.client, server: session.stores.server, chat: session.stores.chat }, false);
    if (result.error) throw new Error(result.error);
  } finally {
    if (file.exists) file.delete();
  }
}

/** Hands the whole log file to the system's share sheet: WhatsApp, e-mail, a folder. */
export async function shareLogs(): Promise<void> {
  const { file } = writeLogsFile(Number.MAX_SAFE_INTEGER);
  await Sharing.shareAsync(file.uri, { mimeType: 'text/plain', dialogTitle: t('settings.logsShare') });
}
