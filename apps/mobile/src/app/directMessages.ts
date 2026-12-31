import { AppState } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { fromByteArray } from 'react-native-quick-base64';
import { DmKeyring, DmService, dmResult, installDmCrypto, localDmApi, sha256Hex } from '@monky/dm';
import { nobleDmCrypto } from '@monky/dm/noble';
import { DmStore } from '@monky/client-core';
import type { DmApi, DmEvent, DmResult } from '@monky/shared';
import { MobileDmFileStore } from '../platform/dmFiles';
import { loadIdentity } from '../platform/identity';
import { mobileLog } from '../platform/log';
import { wipeBotStorage } from './miniapps/storage';
import { monky } from './monky';

installDmCrypto(nobleDmCrypto);

/** A file picked in a conversation's composer, read when the message goes. */
export interface MobileDraftFile {
  uri: string;
  name: string;
  mime: string;
  size: number;
}

export type MobileDmStore = DmStore<MobileDraftFile>;

const listeners = new Set<(event: DmEvent) => void>();
let opening: Promise<DmService | null> | null = null;
let store: MobileDmStore | null = null;
let stopFlushing: (() => void) | null = null;

/** The engine of the identity on this phone, opened on first use; one store per identity. */
function currentService(): Promise<DmService | null> {
  opening ??= (async () => {
    const state = await loadIdentity();
    if (state.kind !== 'ready') return null;
    const keyring = new DmKeyring(state.identity.publicKey, fromByteArray(state.identity.privateKeyDer));
    return new DmService({
      keyring,
      store: MobileDmFileStore.forIdentity(sha256Hex(keyring.identityPublicKey).slice(0, 16)),
      onEvent: event => { for (const listener of [...listeners]) listener(event); },
    });
  })().catch((error: unknown) => {
    mobileLog.error('DM', 'Could not open direct messages', { error: error instanceof Error ? error.message : String(error) });
    opening = null;
    return null;
  });
  return opening;
}

async function withDm<T>(run: (dm: DmService) => T | Promise<T>): Promise<DmResult<T>> {
  const service = await currentService();
  if (!service) return { ok: false, error: { code: 'unavailable', message: 'No identity', details: {} } };
  return dmResult(() => run(service));
}

/** A received file goes to the system share sheet: save it, open it in another app or send it on. */
async function shareFile(file: { name: string; mime: string; data: Uint8Array }): Promise<void> {
  const copy = new File(Paths.cache, file.name || 'file');
  copy.writeSync(file.data);
  await Sharing.shareAsync(copy.uri, { mimeType: file.mime || 'application/octet-stream', dialogTitle: file.name });
}

const api: DmApi = localDmApi({
  withDm,
  saveFile: shareFile,
  onEvent(callback) {
    listeners.add(callback);
    return () => listeners.delete(callback);
  },
});

/**
 * A received or sent file of a conversation, decrypted into the app's private cache so the phone can show
 * or send it; `discard` erases that copy. Null when the file is not here.
 */
export async function openDmFile(peer: string, messageId: string, fileId: string): Promise<{ uri: string; name: string; mime: string; discard: () => void } | null> {
  const result = await api.readAttachment(peer, messageId, fileId);
  if (!result.ok) return null;
  const folder = new Directory(Paths.cache, 'dm-open', fileId);
  folder.create({ intermediates: true, idempotent: true });
  const copy = new File(folder, result.value.name || 'file');
  copy.writeSync(result.value.data);
  return {
    uri: copy.uri, name: result.value.name, mime: result.value.mime,
    discard: () => { if (folder.exists) folder.delete(); },
  };
}

/** Friends and direct messages; null before the identity is ready. */
export function directMessages(): MobileDmStore | null {
  return store;
}

/** Starts the DMs of the identity on this phone: called once it is ready. */
export async function startDirectMessages(): Promise<void> {
  if (store) return;
  const started: MobileDmStore = new DmStore<MobileDraftFile>({
    relay: { sessions: () => monky.allSessions(), session: key => monky.session(key), log: mobileLog },
    places: () => monky.allSessions().map(session => ({
      key: session.key, client: session.client, serverStore: session.serverStore, participants: session.stores.participants,
    })),
    hasFocus: () => AppState.currentState === 'active',
    log: mobileLog,
  });
  store = started;
  // Android may stop an app left in the background at any time: what the engine still holds goes to disk first.
  const subscription = AppState.addEventListener('change', next => {
    if (next !== 'active') void currentService().then(service => service?.flush());
  });
  stopFlushing = () => subscription.remove();
  await started.start(api);
  monky.bus.emit('dm.changed');
}

/** Friends and history that came inside an imported identity file. */
export async function importDirectMessages(data: unknown): Promise<boolean> {
  if (data === undefined || data === null) return false;
  const service = await currentService();
  if (!service) return false;
  try {
    service.importData(data);
    service.flush();
    await store?.reload();
    return true;
  } catch (error) {
    mobileLog.warn('DM', 'Could not import friends from the identity file', { error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Friends, and the history when asked, to seal into an exported identity file. */
export async function exportDirectMessages(includeHistory: boolean): Promise<unknown> {
  return (await currentService())?.exportData(includeHistory);
}

/** Signing out: the DMs stop, and every friend list and history and whatever bots kept on this phone is erased. */
export async function wipeDirectMessages(): Promise<void> {
  const service = await opening;
  opening = null;
  service?.discard();
  stopFlushing?.();
  stopFlushing = null;
  store?.dispose();
  store = null;
  MobileDmFileStore.wipeAll();
  await wipeBotStorage();
  monky.bus.emit('dm.changed');
}
